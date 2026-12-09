/**
 * 当班-外卖管理聚合中心 Host 内核。
 *
 * 每个店铺 = 一个独立 Chromium 进程 + 独立 `--user-data-dir` 持久化 profile。
 * 通过 CDP（Page.startScreencast / Input.*）把画面与输入桥接到 Harness Web UI。
 *
 * 本文件不依赖任何第三方包：只用 Node 内置模块与 Node 22+ 的全局 fetch / WebSocket。
 */

import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { DEFAULT_ERP_ENDPOINT, erpStatus, erpCallTool } from './lib/erp-mcp.js'
import { ProductStore } from './product-db.js'
import { DiscountStore } from './discount-db.js'
import { PlatformStore } from './platform-db.js'
import { ModelTelemetryStore } from './model-telemetry.js'
import { CapabilityKernel } from './capability-kernel.js'
import { meituanManifest } from './adapters/meituan.js'
import { PRODUCT_FIELD_SCHEMA } from './product-field-schema.js'
import { ActionLedger } from './action-ledger.js'
import { UxTelemetryStore } from './ux-telemetry-db.js'

export const API_PREFIX = '/merchant-wall/api/'
export const WS_PATH = '/merchant-wall/ws'

/**
 * 问题 → 处置矩阵。所有 productIssues 产出的 type 都必须在这里有明确去向：
 * auto=可直接建单（有默认值）；input=需要目标值；manual=人工处理；blocked=平台契约未验证；retry=只复读不写。
 */
export const ISSUE_REMEDIATION = {
  missing_image: { mode: 'manual', label: '补主图', reason: '需要可用图片地址与图片写入审批；v1 不做自动生成' },
  missing_detail: { mode: 'input', actionKind: 'detail', label: '补文字详情', requiresValue: true, hint: '可先填模板，执行前人工确认' },
  missing_selling_point: { mode: 'manual', label: '补商品卖点', reason: '卖点字段没有独立写入契约，需人工在平台编辑' },
  missing_store_category: { mode: 'manual', label: '补店内分类', reason: '分类映射需人工选择，避免误挂类目' },
  title_too_short: { mode: 'input', actionKind: 'title', label: '改标题', requiresValue: true, hint: '建议 8–45 字，保留商品识别信息' },
  title_too_long: { mode: 'input', actionKind: 'title', label: '缩短标题', requiresValue: true, hint: '建议 8–45 字' },
  sku_price_invalid: { mode: 'input', actionKind: 'price', label: '改价格', requiresValue: true, hint: '必须大于 0' },
  sku_stock_invalid: { mode: 'input', actionKind: 'stock', label: '修库存', requiresValue: true, hint: '0–99999' },
  sku_stock_zero: { mode: 'auto', actionKind: 'stock', label: '补库存', defaultValue: 10 },
  sku_stock_abnormal: { mode: 'input', actionKind: 'stock', label: '校正库存', requiresValue: true, hint: '0–99999' },
  blocked_presale: { mode: 'blocked', label: '预售配置', reason: '平台日期面板自动化无法稳定写入' },
  read_error: { mode: 'retry', label: '重新读取', reason: '只复读详情，不产生写入' },
  cross_store_category_mismatch: { mode: 'manual', label: '统一类目', reason: '跨店类目映射需人工确认' },
  cross_store_price_spread: { mode: 'auto', actionKind: 'price', label: '跨店对齐价格', crossStore: true },
}

export function issueRemediation(type) {
  return ISSUE_REMEDIATION[String(type || '')] || null
}


/** 读取页面当前选中文本（含同源 iframe 内的输入框选择），供 Host 桥接到系统剪贴板。 */
const CLIPBOARD_READ_SCRIPT = String.raw`(function () {
  function readFrom(doc, label, depth) {
    if (!doc || depth > 4) return null;
    try {
      var active = doc.activeElement;
      if (active) {
        if (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') {
          var start = active.selectionStart;
          var end = active.selectionEnd;
          if (typeof start === 'number' && typeof end === 'number' && end > start) {
            return { text: active.value.slice(start, end), source: label + '/input' };
          }
        }
        if (active.isContentEditable) {
          var editableSel = doc.getSelection();
          if (editableSel && editableSel.toString()) return { text: editableSel.toString(), source: label + '/editable' };
        }
      }
      var sel = doc.getSelection();
      if (sel && sel.toString()) return { text: sel.toString(), source: label };
      var frames = doc.querySelectorAll('iframe');
      for (var i = 0; i < frames.length; i++) {
        try {
          var nested = readFrom(frames[i].contentDocument, label + '>iframe', depth + 1);
          if (nested) return nested;
        } catch (e) {}
      }
    } catch (e) {}
    return null;
  }
  return readFrom(document, 'page', 0) || { text: '', source: '' };
})()`

/** 递归扫描当前页面（含同源 iframe）里的门店ID候选。 */
const PLATFORM_ID_SCAN_SCRIPT = String.raw`(function () {
  var out = { finalUrl: location.href, candidates: [] };
  var seen = {};
  function push(value, source, context) {
    value = String(value == null ? '' : value).trim();
    if (!value || value.length < 3 || value.length > 60) return;
    if (seen[value]) return;
    seen[value] = 1;
    out.candidates.push({ value: value, source: source, context: String(context || '').slice(0, 120) });
  }
  function scanText(text, label) {
    var flat = String(text == null ? '' : text).replace(/\s+/g, ' ');
    var patterns = [
      /(?:门店|店铺|商家|商户)\s*(?:ID|id|编号|编码)\s*[：:]?\s*([A-Za-z0-9_-]{4,})/g,
      /(?:POI|Poi|poi)\s*(?:ID|id)?\s*[：:]?\s*([A-Za-z0-9_-]{4,})/g
    ];
    for (var p = 0; p < patterns.length; p++) {
      var re = patterns[p];
      var m;
      while ((m = re.exec(flat))) push(m[1], label + '/text', m[0]);
    }
  }
  function walk(doc, label, depth) {
    if (!doc || depth > 4) return;
    try {
      scanText(doc.title || '', label + '/title');
      scanText(doc.body ? doc.body.innerText : '', label);
      var inputs = doc.querySelectorAll('input,textarea');
      for (var i = 0; i < inputs.length; i++) {
        var value = inputs[i].value || '';
        if (/^[A-Za-z0-9_-]{4,60}$/.test(value)) push(value, label + '/input', inputs[i].name || inputs[i].id || '');
      }
      var frames = doc.querySelectorAll('iframe');
      for (var j = 0; j < frames.length; j++) {
        try {
          if (frames[j].contentDocument) walk(frames[j].contentDocument, label + '>iframe', depth + 1);
        } catch (e) {}
      }
    } catch (e) {}
  }
  walk(document, 'page', 0);
  try {
    var url = new URL(location.href);
    var keys = ['poiId', 'shopId', 'storeId', 'merchantId', 'poi_id', 'shop_id', 'store_id'];
    for (var k = 0; k < keys.length; k++) {
      var param = url.searchParams.get(keys[k]);
      if (param) push(param, 'url', keys[k]);
    }
  } catch (e) {}
  return out;
})()`

const FRAME_HEADER_BYTES = 7
const FRAME_MAGIC = 1
const MAX_BODY_BYTES = 512 * 1024
const MAX_WS_MESSAGE_BYTES = 2 * 1024 * 1024
const DEFAULT_VIEWPORT = { width: 1440, height: 900 }
const START_TIMEOUT_MS = 30_000
const STOP_TIMEOUT_MS = 8_000

const PLATFORM_LABELS = {
  meituan: '美团外卖商家版',
  eleme: '淘宝闪购商家后台',
  jd: '京东秒送商家',
  douyin: '抖音外卖商家',
  custom: '自定义',
}

/** 各平台 IM 客服工作台的稳定入口；没有登记的平台不自动激活。 */
const IM_URLS = {
  meituan: 'https://shangoue.meituan.com/imworkbench/home?appId=4&clientType=150006#/im/page/workbench/reception',
}

/**
 * 内置采集配方（只读）。用户可通过 PUT /recipes/:platform 覆盖。
 * 每个页面：url + wait(contains/timeoutMs) + fields[{key,label,patterns}]。
 * 提取基于「同源 iframe 递归 innerText + 正则」，不自动写数据（由调用方确认后再写）。
 */
const DEFAULT_PLATFORM_RECIPES = {
  meituan: {
    pages: [
      {
        id: 'store-profile',
        name: '门店资料',
        url: 'https://shangoue.meituan.com/#/page/sellercenter/commonWrapper?tabId=20&menuId=800005',
        wait: { contains: '门店ID', timeoutMs: 20000 },
        fields: [
          { key: 'platformStoreId', label: '平台门店ID', patterns: ['门店ID\\s*([0-9]{4,})'] },
          { key: 'storeName', label: '门店名称', patterns: ['门店名称\\s*([^\\n]{2,80})'] },
          { key: 'address', label: '门店地址', patterns: ['门店地址\\s*([^\\n]{4,120})'] },
          { key: 'businessHours', label: '营业时间', patterns: ['营业时间\\s*([^\\n]{2,80})'] },
          { key: 'announcement', label: '门店公告', patterns: ['门店公告\\s*([^\\n]{2,300})'] },
          { key: 'businessStatus', label: '营业状态', patterns: ['(营业中|休息中|已打烊|暂停营业)'] },
        ],
      },
      {
        id: 'business-overview',
        name: '经营概览',
        url: 'https://shangoue.meituan.com/',
        wait: { contains: '营业额', timeoutMs: 25000 },
        fields: [
          { key: 'revenue', label: '营业额', patterns: ['营业额\\s*[¥￥]?\\s*([0-9][0-9,.]*)'] },
          { key: 'revenueToday', label: '今日收入', patterns: ['今日收入\\s*[¥￥]?\\s*([0-9][0-9,.]*)'] },
          { key: 'validOrders', label: '有效订单数', patterns: ['有效订单数\\s*([0-9]+)'] },
          { key: 'orderCount', label: '订单量', patterns: ['(?:^|\\s)订单量\\s*([0-9]+)'] },
          { key: 'completedOrders', label: '完成订单量', patterns: ['完成订单量\\s*([0-9]+)'] },
          { key: 'cancelledOrders', label: '取消订单量', patterns: ['取消订单量\\s*([0-9]+)'] },
          { key: 'reservedOrders', label: '今日预约单', patterns: ['今日预约单\\s*([0-9]+)'] },
        ],
      },
      {
        id: 'store-info-network',
        name: '门店资料（接口）',
        url: 'https://shangoue.meituan.com/',
        wait: { contains: '营业中', timeoutMs: 20000 },
        networkPatterns: ['/api/poi/poiList', '/api/retail/home/basicInfo'],
        fields: [
          { key: 'platformStoreId', label: '平台门店ID', layer: 'network', urlPattern: '/api/poi/poiList', path: 'data.0.id' },
          { key: 'storeName', label: '门店名称', layer: 'network', urlPattern: '/api/retail/home/basicInfo', path: 'data.wmPoiName' },
          { key: 'businessStatus', label: '营业状态', layer: 'network', urlPattern: '/api/retail/home/basicInfo', path: 'data.wmPoiStatusDesc' },
          { key: 'storeCategory', label: '经营品类', layer: 'network', urlPattern: '/api/poi/poiList', path: 'data.0.category' },
        ],
      },
      {
        id: 'order-summary',
        name: '订单/经营摘要',
        url: 'https://shangoue.meituan.com/#/page/orderbusiness#/order/history',
        wait: { contains: '订单管理', timeoutMs: 20000 },
        networkPatterns: ['/api/retail/v3/order/todayOrderSummary/query', '/gw/api/unified/r/order/list/page/history'],
        fields: [
          { key: 'settleIncome', label: '今日结算收入', layer: 'network', urlPattern: '/api/retail/v3/order/todayOrderSummary/query', path: 'data.settleIncome' },
          { key: 'validOrders', label: '有效订单数', layer: 'network', urlPattern: '/api/retail/v3/order/todayOrderSummary/query', path: 'data.validOrderCount' },
          { key: 'completeOrders', label: '完成订单数', layer: 'network', urlPattern: '/api/retail/v3/order/todayOrderSummary/query', path: 'data.completeOrderCount' },
          { key: 'processOrders', label: '进行中订单', layer: 'network', urlPattern: '/api/retail/v3/order/todayOrderSummary/query', path: 'data.processOrderCount' },
          { key: 'cancelOrders', label: '取消订单数', layer: 'network', urlPattern: '/api/retail/v3/order/todayOrderSummary/query', path: 'data.cancelOrderCount' },
          { key: 'orderListTotal', label: '历史订单总数', layer: 'network', urlPattern: '/gw/api/unified/r/order/list/page/history', path: 'data.pageInfo.totalCount' },
        ],
      },
      {
        id: 'product-list',
        name: '商品列表',
        url: 'https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list',
        wait: { contains: '商品列表', timeoutMs: 20000 },
        networkPatterns: ['searchListPageNew'],
        fields: [
          { key: 'productTotal', label: '商品总数', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.totalCount' },
          { key: 'productPageCount', label: '本页商品数', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.productList.length' },
          { key: 'productName0', label: '首个商品名称', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.productList.0.name' },
          { key: 'productSellCount0', label: '首个商品月售', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.productList.0.sellCount' },
          { key: 'productStatus0', label: '首个商品状态', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.productList.0.sellStatus' },
          { key: 'productPrice0', label: '首个商品价格(分)', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.productList.0.wmProductSkus.0.price' },
          { key: 'productStock0', label: '首个商品库存', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.productList.0.wmProductSkus.0.stock' },
          { key: 'productCategory0', label: '首个商品分类', layer: 'network', urlPattern: 'searchListPageNew', path: 'data.productList.0.categoryName' },
        ],
      },
      {
        id: 'activity-list',
        name: '活动报名',
        url: 'https://shangoue.meituan.com/marketing/shangou/pc/marketingEntry/inviteList',
        wait: { contains: '报名', timeoutMs: 20000 },
        networkPatterns: ['getInviteList', 'getAppliedAmountInfo', 'getCanNotApplyAmountInfo', 'specialActList'],
        fields: [
          { key: 'activityTotal', label: '活动总数', layer: 'network', urlPattern: 'getInviteList', path: 'data.itemsSize' },
          { key: 'activityCount', label: '本页活动数', layer: 'network', urlPattern: 'getInviteList', path: 'data.items.length' },
          { key: 'activityFirstId', label: '首个活动ID', layer: 'network', urlPattern: 'getInviteList', path: 'data.items.0.inviteId' },
          { key: 'activityFirstName', label: '首个活动名称', layer: 'network', urlPattern: 'getInviteList', path: 'data.items.0.name' },
          { key: 'activityFirstType', label: '首个活动类型', layer: 'network', urlPattern: 'getInviteList', path: 'data.items.0.poiPolicyTypeDesc' },
          { key: 'activityFirstStatus', label: '首个活动状态', layer: 'network', urlPattern: 'getInviteList', path: 'data.items.0.enteredStatus' },
          { key: 'activityFirstEndTime', label: '首个活动截止', layer: 'network', urlPattern: 'getInviteList', path: 'data.items.0.endTime' },
          { key: 'activityAppliedTotal', label: '已报名活动数', layer: 'network', urlPattern: 'getAppliedAmountInfo', path: 'data.total' },
          { key: 'activityOverdue', label: '已过期活动数', layer: 'network', urlPattern: 'getCanNotApplyAmountInfo', path: 'data.overdue' },
          { key: 'activitySpecialCount', label: '特殊活动数', layer: 'network', urlPattern: 'specialActList', path: 'data.length' },
        ],
      },
      {
        id: 'bill-reconciliation',
        name: '账单对账',
        url: 'https://shangoue.meituan.com/#/page/finance/pc#/reconciliation',
        wait: { contains: '待结算账单', timeoutMs: 25000 },
        fields: [
          { key: 'accountBalance', label: '账户余额', patterns: ['账户余额\\s*\\(元\\)\\s*[¥￥]\\s*([0-9][0-9,.]*)'] },
          { key: 'settlementPeriodDays', label: '结算账期(天)', patterns: ['结算账期\\s*([0-9]+)\\s*天'] },
          { key: 'pendingNextSettleDate', label: '下一笔待结算日期', patterns: ['待结算账单[\\s\\S]{0,100}?(\\d{4}-\\d{2}-\\d{2})'] },
          { key: 'pendingNextAmount', label: '下一笔待结算金额', patterns: ['待结算账单[\\s\\S]{0,100}?[¥￥]\\s*([0-9][0-9,.]*)'] },
          { key: 'settledLatestDate', label: '最近已结算日期', patterns: ['已结算账单[\\s\\S]{0,120}?(\\d{4}-\\d{2}-\\d{2})'] },
        ],
      },
      {
        id: 'review-overview',
        name: '评价概览',
        url: 'https://shangoue.meituan.com/page/customer#/frontweb/userComment?tab=comment_list',
        wait: { contains: '评价', timeoutMs: 20000 },
        networkPatterns: ['commentSummary', 'comment/dataOverview', 'comment/todoList', 'comment/r/list'],
        fields: [
          { key: 'reviewTotal', label: '评价总数', layer: 'network', urlPattern: 'commentSummary', path: 'data.commentCnt' },
          { key: 'reviewBizScore', label: '综合分', layer: 'network', urlPattern: 'commentSummary', path: 'data.bizScore' },
          { key: 'reviewTasteScore', label: '口味分', layer: 'network', urlPattern: 'commentSummary', path: 'data.tasteScore' },
          { key: 'reviewQualityScore', label: '品质分', layer: 'network', urlPattern: 'commentSummary', path: 'data.qualityScore' },
          { key: 'reviewPackScore', label: '包装分', layer: 'network', urlPattern: 'commentSummary', path: 'data.packScore' },
          { key: 'reviewDeliveryScore', label: '配送分', layer: 'network', urlPattern: 'commentSummary', path: 'data.deliveryScore' },
          { key: 'reviewAvgDeliveryTime', label: '平均配送时长', layer: 'network', urlPattern: 'commentSummary', path: 'data.avgDeliveryTime' },
          { key: 'reviewGoodCount', label: '好评数', layer: 'network', urlPattern: 'comment/dataOverview', path: 'data.goodCommentCnt' },
          { key: 'reviewMidCount', label: '中评数', layer: 'network', urlPattern: 'comment/dataOverview', path: 'data.midCommentCnt' },
          { key: 'reviewBadCount', label: '差评数', layer: 'network', urlPattern: 'comment/dataOverview', path: 'data.badCommentCnt' },
          { key: 'reviewUnrepliedMidBad', label: '未回复中差评(昨日)', layer: 'network', urlPattern: 'comment/todoList', path: 'data.midBadCommentCntNoReplyYesterday' },
          { key: 'reviewUnreportedMidBad', label: '未申诉中差评(昨日)', layer: 'network', urlPattern: 'comment/todoList', path: 'data.midBadCommentCntNoReportYesterday' },
          { key: 'reviewListTotal', label: '评价列表总数', layer: 'network', urlPattern: 'comment/r/list', path: 'data.total' },
          { key: 'reviewListPageCount', label: '评价列表页数', layer: 'network', urlPattern: 'comment/r/list', path: 'data.pageCount' },
        ],
      },
      {
        id: 'notice-summary',
        name: '平台消息摘要',
        url: 'https://shangoue.meituan.com/',
        wait: { contains: '平台消息', timeoutMs: 20000 },
        fields: [
          { key: 'noticeUnreadCount', label: '未读平台消息数', patterns: ['平台消息\\s*([0-9]+)'] },
          { key: 'noticeFirstTitle', label: '首条通知标题', patterns: ['(?:合规提醒|规则政策|考核规范|招商活动|功能更新|店铺运营)[：:]\\s*([^\\n]{2,80})'] },
          { key: 'noticeFirstBody', label: '首条通知正文', patterns: ['(?:合规提醒|规则政策|考核规范)[：:][^\\n]{0,120}\\n?([^\\n]{8,160})'] },
        ],
      },
      {
        id: 'violation-list',
        name: '违规列表',
        url: 'https://waimaieapp.meituan.com/h5/gov/h5-home/recordList?type=1&tabType',
        wait: { contains: '违规', timeoutMs: 20000 },
        networkPatterns: ['violation/list', 'violation/statistics', 'violation/scene/list'],
        fields: [
          { key: 'violationTotal', label: '违规总数', layer: 'network', urlPattern: 'violation/list', path: 'data.total' },
          { key: 'violationPageCount', label: '本页违规数', layer: 'network', urlPattern: 'violation/list', path: 'data.list.length' },
          { key: 'violationFirstId', label: '首条违规ID', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.newViolationId' },
          { key: 'violationFirstRule', label: '首条违规规则', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.ruleTitle' },
          { key: 'violationFirstScene', label: '首条违规场景', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.violationScene' },
          { key: 'violationFirstReason', label: '首条违规原因', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.violationReason' },
          { key: 'violationFirstLevel', label: '首条违规等级', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.violationLevel' },
          { key: 'violationFirstTime', label: '首条违规时间', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.notificationTime' },
          { key: 'violationFirstAction', label: '首条处置动作', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.actionDesc' },
          { key: 'violationFirstAppeal', label: '首条申诉状态', layer: 'network', urlPattern: 'violation/list', path: 'data.list.0.appealStatus' },
          { key: 'violationUnread', label: '未读违规数', layer: 'network', urlPattern: 'violation/statistics', path: 'data.statistics.unreadViolationCnt' },
          { key: 'violationPending', label: '待处理违规数', layer: 'network', urlPattern: 'violation/statistics', path: 'data.statistics.pendingViolationCnt' },
          { key: 'violationAll', label: '全部违规数', layer: 'network', urlPattern: 'violation/statistics', path: 'data.statistics.allViolation.allCnt' },
          { key: 'violationAppealPending', label: '待申诉数', layer: 'network', urlPattern: 'violation/statistics', path: 'data.statistics.allAppeal.pending' },
          { key: 'violationSceneCount', label: '违规场景数', layer: 'network', urlPattern: 'violation/scene/list', path: 'data.list.length' },
        ],
      },
      {
        id: 'notice-center',
        name: '平台消息中心',
        url: 'https://shangoue.meituan.com/',
        wait: { contains: '平台消息', timeoutMs: 20000 },
        steps: [{ type: 'click', selector: '.operation-area .notice-box', waitMs: 1200 }],
        networkPatterns: ['retail/msg/v3/internal/list/v2', 'retail/msg/v3/unread/count'],
        fields: [
          { key: 'noticeCenterUnread', label: '未读消息数', layer: 'network', urlPattern: 'retail/msg/v3/unread/count', path: 'data.unreadCnt' },
          { key: 'noticeCenterTotal', label: '消息总数', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.totalCnt' },
          { key: 'noticeCenterListCount', label: '本页消息数', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.internalList.length' },
          { key: 'noticeCenterFirstTitle', label: '首条消息标题', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.internalList.0.title' },
          { key: 'noticeCenterFirstContent', label: '首条消息摘要', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.internalList.0.profile' },
          { key: 'noticeCenterFirstCategory', label: '首条消息分类', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.internalList.0.category.categoryName' },
          { key: 'noticeCenterFirstTag', label: '首条消息标签', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.internalList.0.category.categoryTagName' },
          { key: 'noticeCenterFirstTime', label: '首条消息时间', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.internalList.0.pubTime' },
          { key: 'noticeCenterFirstRead', label: '首条消息已读', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.internalList.0.read' },
          { key: 'noticeCenterCategoryCount', label: '消息分类数', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.categoryTagList.length' },
          { key: 'noticeCenterFirstCategoryUnread', label: '首分类未读数', layer: 'network', urlPattern: 'retail/msg/v3/internal/list/v2', path: 'data.categoryTagList.0.unreadCnt' },
        ],
      },
    ],
  },
  eleme: {
    pages: [
      {
        id: 'store-info-network',
        name: '门店资料（接口）',
        url: 'https://nr.ele.me/#/pc/storeSetupPc/setting/shop',
        wait: { contains: '店铺设置', timeoutMs: 20000 },
        networkPatterns: ['getshopuserinfo'],
        fields: [
          { key: 'platformStoreId', label: '平台门店ID', layer: 'network', urlPattern: 'getshopuserinfo', path: 'data.data.eleId' },
          { key: 'storeName', label: '门店名称', layer: 'network', urlPattern: 'getshopuserinfo', path: 'data.data.merchantName' },
          { key: 'city', label: '城市', layer: 'network', urlPattern: 'getshopuserinfo', path: 'data.data.cityName' },
          { key: 'categoryId', label: '经营品类ID', layer: 'network', urlPattern: 'getshopuserinfo', path: 'data.data.categoryId' },
        ],
      },
      {
        id: 'store-auth-network',
        name: '经营主体/地址（接口）',
        url: 'https://nr.ele.me/#/pc/businessfilingregistration/',
        wait: { contains: '经营主体信息', timeoutMs: 20000 },
        networkPatterns: ['getauthshop'],
        fields: [
          { key: 'address', label: '门店地址', layer: 'network', urlPattern: 'getauthshop', path: 'data.data.address' },
          { key: 'shopName', label: '资质门店名称', layer: 'network', urlPattern: 'getauthshop', path: 'data.data.shopName' },
          { key: 'authCategoryName', label: '资质经营品类', layer: 'network', urlPattern: 'getauthshop', path: 'data.data.categoryName' },
        ],
      },
    ],
  },
}

const BROWSER_CANDIDATES = () => {
  const list = []
  const env = process.env.DSH_MERCHANT_WALL_BROWSER
  if (env) list.push(env)
  const pf = process.env.ProgramFiles || 'C:\\Program Files'
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  list.push(
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    path.join(local, 'Chromium', 'Application', 'chrome.exe'),
  )
  return list
}

/** @returns {{ok: boolean, path: string|null, candidates: string[]}} */
export function detectBrowser() {
  const candidates = BROWSER_CANDIDATES()
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return { ok: true, path: candidate, candidates }
    } catch {}
  }
  return { ok: false, path: null, candidates }
}

function now() {
  return Date.now()
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function withTimeout(promise, ms, label = '操作') {
  let timer = null
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new UserError(label + '超时（' + Math.round(ms / 1000) + 's）')), Math.max(1000, Number(ms) || 1000))
    if (typeof timer.unref === 'function') timer.unref()
  })
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer) })
}

function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

class UserError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UserError'
  }
}

// ---- 共享凭据键（DSH .credentials.yaml 启动期解析） --------------------
// 只允许 <scope>/<id>，两段都必须匹配 ^[a-z][a-z0-9-]*$。
// 任何凭据键都必须经过这里；禁止在调用点手拼。
export const CREDENTIAL_KEY_RE = /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/

/** 把任意店铺 ID 归一为合法 id 段：小写、非 [a-z0-9-] → -、去首尾 -、字母开头、空值 unknown。 */
export function sanitizeCredentialId(storeId) {
  const raw = String(storeId == null ? '' : storeId).trim().toLowerCase()
  let id = raw.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (id === '') return 'unknown'
  if (!/^[a-z]/.test(id)) id = `s-${id}`
  return id
}

/** 校验完整凭据键；非法键直接拒绝，绝不落盘。 */
export function assertCredentialKey(key) {
  if (typeof key !== 'string' || !CREDENTIAL_KEY_RE.test(key)) {
    throw new UserError(`凭据键非法：${String(key)}（必须为 <scope>/<id>，两段匹配 ^[a-z][a-z0-9-]*$）`)
  }
  return key
}

function log(...args) {
  // 保持 Host 日志安静；只有异常路径需要诊断信息
  console.error('[merchant-browser-wall]', ...args)
}

// ---------------------------------------------------------------------------
// WebSocket wire helpers（服务端手写，避免第三方依赖）
// ---------------------------------------------------------------------------

function acceptKey(key) {
  return createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
}

function encodeWsFrame(opcode, payload) {
  const length = payload.length
  let header
  if (length < 126) {
    header = Buffer.alloc(2)
    header[1] = length
  } else if (length < 65536) {
    header = Buffer.alloc(4)
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  header[0] = 0x80 | opcode
  return Buffer.concat([header, payload])
}

class WsPeer {
  constructor(hub, socket, head) {
    this.hub = hub
    this.socket = socket
    this.closed = false
    this.buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0)
    this.fragments = []
    this.fragmentBytes = 0
    this.pendingFrames = new Map()
    this.flushScheduled = false
    this.drainAttached = false
    socket.setNoDelay?.(true)
    socket.on('data', chunk => this.onData(chunk))
    socket.on('error', () => this.destroy())
    socket.on('close', () => this.markClosed())
    socket.on('end', () => this.markClosed())
  }

  markClosed() {
    if (this.closed) return
    this.closed = true
    this.pendingFrames.clear()
    this.hub.clients.delete(this)
  }

  destroy() {
    this.markClosed()
    try {
      this.socket.destroy()
    } catch {}
  }

  onData(chunk) {
    if (this.closed) return
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    try {
      this.parse()
    } catch (error) {
      log('websocket parse failed', error)
      this.destroy()
    }
  }

  parse() {
    while (!this.closed) {
      const buffer = this.buffer
      if (buffer.length < 2) return
      const first = buffer[0]
      const second = buffer[1]
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        const big = buffer.readBigUInt64BE(2)
        if (big > BigInt(MAX_WS_MESSAGE_BYTES)) throw new Error('websocket message too large')
        length = Number(big)
        offset = 10
      }
      if (length > MAX_WS_MESSAGE_BYTES) throw new Error('websocket message too large')
      let maskKey = null
      if (masked) {
        if (buffer.length < offset + 4) return
        maskKey = buffer.subarray(offset, offset + 4)
        offset += 4
      }
      if (buffer.length < offset + length) return
      const payload = Buffer.from(buffer.subarray(offset, offset + length))
      if (maskKey) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3]
      }
      this.buffer = buffer.subarray(offset + length)
      this.onFrame(fin, opcode, payload)
    }
  }

  onFrame(fin, opcode, payload) {
    if (opcode === 0x0) {
      // continuation
      this.fragments.push(payload)
      this.fragmentBytes += payload.length
      if (this.fragmentBytes > MAX_WS_MESSAGE_BYTES) throw new Error('websocket message too large')
      if (fin) {
        const merged = Buffer.concat(this.fragments)
        this.fragments = []
        this.fragmentBytes = 0
        this.onMessage(merged)
      }
      return
    }
    if (opcode === 0x8) {
      this.sendFrame(0x8, Buffer.alloc(0))
      this.destroy()
      return
    }
    if (opcode === 0x9) {
      this.sendFrame(0xa, payload)
      return
    }
    if (opcode === 0xa) return
    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        this.fragments = [payload]
        this.fragmentBytes = payload.length
        return
      }
      this.onMessage(payload)
    }
  }

  onMessage(payload) {
    if (payload.length > MAX_WS_MESSAGE_BYTES) return
    let message
    try {
      message = JSON.parse(payload.toString('utf8'))
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    this.hub.onClientMessage(this, message)
  }

  sendFrame(opcode, payload) {
    if (this.closed) return false
    try {
      const ok = this.socket.write(encodeWsFrame(opcode, payload))
      return ok
    } catch {
      this.destroy()
      return false
    }
  }

  sendJson(value) {
    return this.sendFrame(0x1, Buffer.from(JSON.stringify(value), 'utf8'))
  }

  /** 帧只保留最新一帧，避免慢客户端积压。 */
  pushFrame(seq, frame, meta) {
    if (this.closed) return
    const header = Buffer.alloc(FRAME_HEADER_BYTES)
    header[0] = FRAME_MAGIC
    header.writeUInt16BE(seq & 0xffff, 1)
    header.writeUInt16BE(Math.min(0xffff, meta.width | 0), 3)
    header.writeUInt16BE(Math.min(0xffff, meta.height | 0), 5)
    this.pendingFrames.set(seq, Buffer.concat([header, frame]))
    this.scheduleFlush()
  }

  scheduleFlush() {
    if (this.flushScheduled || this.closed) return
    this.flushScheduled = true
    setImmediate(() => {
      this.flushScheduled = false
      this.flushFrames()
    })
  }

  flushFrames() {
    if (this.closed || this.pendingFrames.size === 0) return
    const batch = [...this.pendingFrames]
    this.pendingFrames.clear()
    for (const [, data] of batch) {
      if (!this.sendFrame(0x2, data)) return
    }
  }
}

class WsHub {
  constructor(core) {
    this.core = core
    this.clients = new Set()
  }

  handleUpgrade(req, socket, head) {
    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname !== WS_PATH) {
      socket.destroy()
      return
    }
    const key = req.headers['sec-websocket-key']
    if (typeof key !== 'string' || key.length === 0) {
      socket.destroy()
      return
    }
    try {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
          '\r\n',
      )
    } catch {
      socket.destroy()
      return
    }
    const peer = new WsPeer(this, socket, head)
    this.clients.add(peer)
    this.core.sendInventory(peer)
    return peer
  }

  onClientMessage(peer, message) {
    try {
      if (message.op === 'ping') {
        peer.sendJson({ op: 'pong' })
        return
      }
      if (message.op === 'attach') {
        this.core.sendInventory(peer)
        return
      }
      if (message.op === 'input') {
        const storeId = typeof message.storeId === 'string' ? message.storeId : ''
        const event = message.event
        if (!storeId || !event || typeof event !== 'object') return
        this.core.dispatchInput(storeId, event).catch(error => {
          peer.sendJson({ op: 'error', message: error instanceof Error ? error.message : String(error) })
        })
        return
      }
    } catch (error) {
      log('websocket message failed', error)
    }
  }

  broadcastState(state) {
    for (const peer of this.clients) peer.sendJson({ op: 'state', store: state })
  }

  broadcastFrame(seq, frame, meta) {
    for (const peer of this.clients) peer.pushFrame(seq, frame, meta)
  }

  dispose() {
    for (const peer of [...this.clients]) peer.destroy()
    this.clients.clear()
  }
}

// ---------------------------------------------------------------------------
// CDP
// ---------------------------------------------------------------------------

class CdpConnection {
  constructor(url) {
    this.url = url
    this.ws = null
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    this.closed = false
  }

  async connect(timeoutMs = 15_000) {
    await new Promise((resolve, reject) => {
      let settled = false
      const ws = new WebSocket(this.url)
      this.ws = ws
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          ws.close()
        } catch {}
        reject(new Error('CDP 连接超时'))
      }, timeoutMs)
      ws.onopen = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      ws.onerror = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error('CDP 连接失败'))
      }
      ws.onclose = () => {
        this.closed = true
        for (const [, entry] of this.pending) entry.reject(new Error('CDP 连接已关闭'))
        this.pending.clear()
      }
      ws.onmessage = event => this.onMessage(event)
    })
    return this
  }

  onMessage(event) {
    let message
    try {
      message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
    } catch {
      return
    }
    if (message.id) {
      const entry = this.pending.get(message.id)
      if (!entry) return
      this.pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)))
      else entry.resolve(message.result)
      return
    }
    if (typeof message.method === 'string') {
      const set = this.listeners.get(message.method)
      if (set) for (const listener of [...set]) {
        try {
          listener(message.params || {})
        } catch (error) {
          log('CDP listener failed', message.method, error)
        }
      }
    }
  }

  on(method, listener) {
    let set = this.listeners.get(method)
    if (!set) {
      set = new Set()
      this.listeners.set(method, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
    }
  }

  send(method, params = {}) {
    if (this.closed || !this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error('CDP 未连接'))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  close() {
    this.closed = true
    try {
      this.ws?.close()
    } catch {}
  }
}

function wsUrl(base, pathname) {
  return `ws://127.0.0.1:${base}${pathname}`
}

async function fetchJson(url, timeoutMs = 5000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

// ---------------------------------------------------------------------------
// Browser session（一个店铺 = 一个浏览器进程）
// ---------------------------------------------------------------------------

class BrowserSession {
  constructor(core, store) {
    this.core = core
    this.store = store
    this.state = 'stopped'
    this.error = null
    this.proc = null
    this.pid = null
    this.debugPort = null
    this.browserWsPath = null
    this.cdp = null
    this.imCdp = null
    this.imDataCdp = null
    this.activeTarget = 'main'
    this.layout = 'single'
    this.lastImFrame = null
    this.lastImMeta = { width: 0, height: 0, at: 0 }
    this.imFrameAt = 0
    this.imSummaryTimer = null
    this.imSummary = null
    this.imHistory = []
    this.imEvents = []
    this.imMessages = null
    this.imArchives = new Map()
    this.imArchiveTimers = new Map()
    this.closing = false
    this.startedAt = 0
    this.lastFrame = null
    this.lastMeta = { width: 0, height: 0, at: 0 }
    this.title = ''
    this.currentUrl = ''
    this.disposers = []
    this.stateTimer = null
    this.cookieTimer = null
    this.titleTimer = null
    this.im = {
      status: 'inactive',
      targetId: '',
      url: '',
      title: '',
      activatedAt: 0,
      lastError: '',
      attempts: 0,
      checking: false,
      timer: null,
    }
  }

  get profileDir() {
    return path.join(this.core.dataDir, 'profiles', this.store.id)
  }

  publish() {
    if (this.stateTimer) return
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null
      this.core.emitState(this)
    }, 80)
  }

  publicState() {
    const store = this.store
    return {
      id: store.id,
      seq: store.seq,
      logicalPid: store.logicalPid,
      name: store.name,
      platform: store.platform,
      platformLabel: PLATFORM_LABELS[store.platform] || store.platform,
      url: store.url,
      color: store.color,
      autoStart: store.autoStart,
      profileDir: this.profileDir,
      state: this.state,
      error: this.error,
      pid: this.pid,
      debugPort: this.debugPort,
      title: this.title,
      currentUrl: this.currentUrl,
      frame: { ...this.lastMeta },
      lastUsedAt: store.lastUsedAt || 0,
      account: normalizeAccount(store.account),
      secretConfigured: this.core.hasSecret.get(store.id) === true,
      brandName: store.brandName || '',
      aliases: Array.isArray(store.aliases) ? store.aliases.slice() : [],
      physicalStoreId: store.physicalStoreId || null,
      platformStoreId: store.platformStoreId || '',
      cdpPid: Number.isInteger(store.cdpPid) && store.cdpPid > 0 ? store.cdpPid : null,
      cdpPidAt: Number(store.cdpPidAt) || 0,
      cdpPidSource: store.cdpPidSource || '',
      schedule: normalizeSchedule(store.schedule),
      im: this.imView(),
      activeTarget: this.activeTarget,
      layout: this.layout,
      imEventFilter: normalizeImEventFilter(store.imEventFilter),
    }
  }

  imView() {
    return {
      status: this.im.status,
      targetId: this.im.targetId,
      url: this.im.url,
      title: this.im.title,
      activatedAt: this.im.activatedAt,
      lastError: this.im.lastError,
      attempts: this.im.attempts,
      summary: this.imSummary,
      events: this.imEvents.slice(-5),
      recentMessages: this.imMessages?.messages ? this.imMessages.messages.slice(-10) : [],
    }
  }

  async launch() {
    if (this.state === 'running' || this.state === 'booting') return this
    this.state = 'booting'
    this.error = null
    this.publish()

    const browserPath = this.core.resolveBrowserPath()
    if (!browserPath) {
      this.fail('未找到 Chromium 内核浏览器：请安装 Chrome / Edge，或在环境变量 DSH_MERCHANT_WALL_BROWSER 指定可执行文件路径')
      return this
    }
    const profileDir = this.profileDir
    await fsp.mkdir(profileDir, { recursive: true })
    // 清理上一次运行留下的端口文件与锁
    for (const name of ['DevToolsActivePort', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      try {
        await fsp.rm(path.join(profileDir, name), { force: true, recursive: true })
      } catch {}
    }

    const args = [
      ...(this.core.headless ? ['--headless=new'] : []),
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=Translate,MediaRouter,OptimizationHints,CalculateNativeWinOcclusion',
      '--force-device-scale-factor=1',
      `--window-size=${this.core.viewport.width},${this.core.viewport.height}`,
      '--lang=zh-CN',
      `--user-agent=${this.core.userAgent}`,
      '--hide-crash-restore-bubble',
      '--disable-popup-blocking',
      this.store.url,
    ]

    let proc
    try {
      proc = spawn(browserPath, args, {
        stdio: 'ignore',
        windowsHide: true,
        detached: false,
      })
    } catch (error) {
      this.fail(`无法启动浏览器：${error instanceof Error ? error.message : String(error)}`)
      return this
    }
    this.proc = proc
    this.pid = proc.pid
    this.core.trackRuntime(this)
    proc.once('exit', (code, signal) => {
      if (this.closing || this.state === 'stopped' || this.state === 'error') return
      // Windows Edge/Chrome 可能由一个启动器进程拉起真正浏览器后，启动器以 code=0 退出。
      // 启动阶段不要把这个 0 退出当失败，交给 waitForDevToolsPort 判断真实端口。
      if (this.state === 'booting' && code === 0 && !signal) return
      this.state = 'error'
      this.error = `浏览器进程意外退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）`
      this.pid = null
      this.debugPort = null
      this.cdp?.close()
      this.cdp = null
      this.publish()
      this.core.emitState(this)
    })

    try {
      const portInfo = await this.waitForDevToolsPort(profileDir, START_TIMEOUT_MS)
      this.debugPort = portInfo.port
      this.browserWsPath = portInfo.browserPath
    } catch (error) {
      this.fail(`浏览器启动失败：${error instanceof Error ? error.message : String(error)}`)
      await this.forceKill()
      return this
    }
    this.publish()

    try {
      const target = await this.waitForPageTarget(this.debugPort, START_TIMEOUT_MS)
      const cdp = new CdpConnection(target.webSocketDebuggerUrl)
      await cdp.connect(15_000)
      this.cdp = cdp
      this.currentUrl = target.url || ''
      cdp.on('Page.screencastFrame', params => this.onScreencastFrame(params))
      cdp.on('Page.frameNavigated', params => {
        const frame = params?.frame
        if (frame && !frame.parentId && typeof frame.url === 'string' && !frame.url.startsWith('about:')) {
          this.currentUrl = frame.url
          this.publish()
          this.handleImNavigation()
          // 前进/后退可能命中 BFCache，不触发 loadEventFired；这里补一次标题刷新
          this.scheduleTitleRefresh()
        }
      })
      cdp.on('Page.domContentEventFired', () => this.scheduleTitleRefresh())
      cdp.on('Page.loadEventFired', () => {
        this.refreshTitle().catch(() => {})
        this.publish()
        setTimeout(() => { this.emitTargetScreenshot(this.cdp).catch(() => {}) }, 2500)
      })
      await cdp.send('Page.enable')
      await cdp.send('Runtime.enable')
      await cdp.send('Network.enable').catch(() => {})
      // 固定页面视口：让截帧尺寸、鼠标坐标与前端画布一一对应
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: this.core.viewport.width,
        height: this.core.viewport.height,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await this.startMainScreencast()
      // attach 后主动取一次标题/URL：极快的页面可能在 attach 前就完成加载，错过 load 事件
      this.refreshTitle().catch(() => {})
      // 启动参数已经带上 URL；若目标页不是店铺 URL（例如恢复会话后停在别的页面），主动导航
      if (!this.sameUrl(this.currentUrl, this.store.url)) {
        await this.navigate(this.store.url).catch(() => {})
      }
      this.state = 'running'
      this.error = null
      this.startedAt = now()
      this.store.lastUsedAt = now()
      this.core.persistSoon()
      this.startCookiePersistTimer()
      // 通过浏览器级 CDP 记录「持有本店登录态的浏览器进程 PID」，与 profile 目录一起构成可审计的关联。
      await this.captureCdpPid().catch(() => {})
      this.publish()
      // IM 是登录后自动常驻的后台 target，不等用户点开；先给主页面留出登录/跳转时间。
      this.scheduleImEnsure(2500)
    } catch (error) {
      this.fail(`浏览器调试通道连接失败：${error instanceof Error ? error.message : String(error)}`)
      await this.forceKill()
    }
    return this
  }

  /**
   * 通过浏览器级 CDP 的 SystemInfo.getProcessInfo 取浏览器进程 PID（登录态持有者）。
   * 页面级 target 不支持该命令，必须连 DevToolsActivePort 里的 browser target。
   * 失败时回退到 spawn 的进程 PID，并标记来源，便于排查。
   */
  async captureCdpPid() {
    let pid = null
    let source = ''
    if (this.debugPort && this.browserWsPath) {
      try {
        const connection = new CdpConnection(wsUrl(this.debugPort, this.browserWsPath))
        await connection.connect(3000)
        try {
          const info = await connection.send('SystemInfo.getProcessInfo')
          const processes = Array.isArray(info?.processInfo) ? info.processInfo : []
          const browser = processes.find(item => item && item.type === 'browser')
          if (browser && Number.isInteger(browser.id) && browser.id > 0) {
            pid = browser.id
            source = 'cdp'
          }
        } finally {
          connection.close()
        }
      } catch {}
    }
    if (!pid && this.pid) {
      pid = this.pid
      source = 'spawn'
    }
    if (!pid) return null
    this.store.cdpPid = pid
    this.store.cdpPidAt = now()
    this.store.cdpPidSource = source
    this.core.persistSoon()
    this.publish()
    return { pid, source }
  }

  sameUrl(a, b) {    try {
      const ua = new URL(a)
      const ub = new URL(b)
      return ua.origin === ub.origin && ua.pathname === ub.pathname
    } catch {
      return false
    }
  }

  async waitForDevToolsPort(profileDir, timeoutMs) {
    const file = path.join(profileDir, 'DevToolsActivePort')
    const started = now()
    while (now() - started < timeoutMs) {
      if (this.proc && this.proc.exitCode !== null && this.proc.exitCode !== 0) {
        throw new Error(`浏览器进程已退出（code=${this.proc.exitCode}）`)
      }
      try {
        const text = await fsp.readFile(file, 'utf8')
        const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        const port = Number(lines[0])
        if (Number.isInteger(port) && port > 0) {
          return { port, browserPath: lines[1] || '' }
        }
      } catch {}
      await sleep(100)
    }
    throw new Error('等待 DevTools 端口超时')
  }

  async waitForPageTarget(port, timeoutMs) {
    const started = now()
    let lastError = null
    while (now() - started < timeoutMs) {
      if (this.proc && this.proc.exitCode !== null && this.proc.exitCode !== 0) {
        throw new Error(`浏览器进程已退出（code=${this.proc.exitCode}）`)
      }
      try {
        const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`)
        const pages = targets.filter(target => target && target.type === 'page' && target.webSocketDebuggerUrl)
        if (pages.length > 0) {
          const preferred = pages.find(target => this.sameUrl(target.url, this.store.url))
          return preferred || pages[0]
        }
      } catch (error) {
        lastError = error
      }
      await sleep(150)
    }
    throw new Error(`等待页面就绪超时${lastError ? `：${lastError.message}` : ''}`)
  }

  onScreencastFrame(params) {
    if (!params || !params.data) return
    if (params.sessionId !== undefined) {
      this.cdp?.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
    }
    const frame = Buffer.from(params.data, 'base64')
    const metadata = params.metadata || {}
    this.lastFrame = frame
    this.lastMeta = {
      width: Number(metadata.deviceWidth) || this.core.viewport.width,
      height: Number(metadata.deviceHeight) || this.core.viewport.height,
      at: now(),
    }
    this.core.emitFrame(this, frame, this.lastMeta)
  }

  async startMainScreencast() {
    if (!this.cdp) return
    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: this.core.quality,
      maxWidth: this.core.viewport.width,
      maxHeight: this.core.viewport.height,
      everyNthFrame: 2,
    })
  }

  onImScreencastFrame(params) {
    if (!params || !params.data) return
    if (params.sessionId !== undefined) {
      this.imCdp?.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
    }
    const frame = Buffer.from(params.data, 'base64')
    const metadata = params.metadata || {}
    const meta = {
      width: Number(metadata.deviceWidth) || this.core.viewport.width,
      height: Number(metadata.deviceHeight) || this.core.viewport.height,
      at: now(),
    }
    if (this.layout === 'split') {
      // 分屏时主画面继续走二进制帧，IM 帧走 JSON；限到约 4fps，避免 WS 拥塞。
      if (meta.at - this.imFrameAt < 220) return
      this.imFrameAt = meta.at
      this.lastImFrame = frame
      this.lastImMeta = meta
      this.core.emitImFrame(this, frame, meta)
      return
    }
    this.lastFrame = frame
    this.lastMeta = meta
    this.core.emitFrame(this, frame, meta)
  }

  async emitTargetScreenshot(cdp) {
    if (!cdp) return
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: this.core.quality })
      if (!shot?.data) return
      this.lastFrame = Buffer.from(shot.data, 'base64')
      this.lastMeta = { width: this.core.viewport.width, height: this.core.viewport.height, at: now() }
      this.core.saveStoreSnapshot(this.store.id, this.lastFrame).catch(() => {})
      this.core.emitFrame(this, this.lastFrame, this.lastMeta)
    } catch {}
  }

  startImSummaryTimer() {
    if (this.imSummaryTimer) return
    this.imSummaryTimer = setInterval(() => {
      this.collectImSummary().catch(() => {})
    }, 30_000)
    if (typeof this.imSummaryTimer.unref === 'function') this.imSummaryTimer.unref()
    setTimeout(() => this.collectImSummary().catch(() => {}), 1500).unref?.()
  }

  stopImSummaryTimer() {
    if (!this.imSummaryTimer) return
    clearInterval(this.imSummaryTimer)
    this.imSummaryTimer = null
  }

  /** 只读抓取 IM 会话概览（未读/接待中/最近会话），不发送消息、不改已读。 */
  async collectImSummary() {
    if (this.state !== 'running' || this.im.status !== 'ready' || this.closing) return null
    const poiId = String(this.store.platformStoreId || '').trim()
    if (!poiId) return null
    let connection = this.imDataCdp || this.imCdp
    let temporary = false
    try {
      if (!connection) {
        const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/list`)
        if (!res.ok) throw new UserError(`读取 target 列表失败：HTTP ${res.status}`)
        const pages = await res.json()
        const targetInfo = (Array.isArray(pages) ? pages : []).find(item => item && item.type === 'page' && /imworkbench|im\/page/i.test(item.url || ''))
        if (!targetInfo?.webSocketDebuggerUrl) throw new UserError('未找到 IM target')
        connection = new CdpConnection(targetInfo.webSocketDebuggerUrl)
        await connection.connect(6000)
        temporary = true
      }
      await connection.send('Runtime.enable').catch(() => {})
      const regionId = String(process.env.MEITUAN_REGION_ID || '0')
      const expression = `(async () => {
        try {
          const url = 'https://shangoue.meituan.com/gw/api/implatform/dialog/all/query?appId=4&clientType=150006&os=pc&region_id=' + encodeURIComponent(${JSON.stringify(regionId)}) + '&region_version=1777463785';
          const res = await fetch(url, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ poiId: ${JSON.stringify(poiId)}, appId: '4', clientType: '150006', pageNum: 1, pageSize: 50 }),
          });
          const json = await res.json();
          if (!json || json.code !== 0 || !json.data || !json.data.dialog) return { ok: false, error: (json && json.msg) || 'bad response' };
          const d = json.data.dialog;
          const pick = (row) => row ? {
            dialogId: row.dialogId || 0,
            title: row.title || '',
            nickname: row.userInfo && row.userInfo.nickname || '',
            lastMessage: row.lastMsgInfo && row.lastMsgInfo.summary && row.lastMsgInfo.summary.contentSummary && row.lastMsgInfo.summary.contentSummary.summary || '',
            lastMessageAt: row.lastMsgInfo && row.lastMsgInfo.lastMsgTime || 0,
            unread: row.unReadNum || row.unRead || 0,
            status: row.status || '',
            poiName: row.poiName || '',
          } : null;
          const all = (d.ALL && Array.isArray(d.ALL.data)) ? d.ALL.data : [];
          const replied = (d.REPLIED && Array.isArray(d.REPLIED.data)) ? d.REPLIED.data : [];
          return {
            ok: true,
            totalSessions: (d.ALL && d.ALL.total) || all.length,
            unreadSessions: (d.UN_READ && d.UN_READ.total) || 0,
            activeSessions: (d.REPLIED && d.REPLIED.total) || replied.length,
            active: pick(replied[0] || all[0] || null),
            sessions: all.slice(0, 8).map(pick).filter(Boolean),
          };
        } catch (e) { return { ok: false, error: String(e) } }
      })()`
      const result = await connection.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      const value = result?.result?.value
      if (value && value.ok) {
        const previous = this.imSummary && !this.imSummary.error ? this.imSummary : null
        const next = {
          at: now(),
          totalSessions: Number(value.totalSessions) || 0,
          unreadSessions: Number(value.unreadSessions) || 0,
          activeSessions: Number(value.activeSessions) || 0,
          active: value.active || null,
          sessions: Array.isArray(value.sessions) ? value.sessions : [],
        }
        this.imSummary = next
        const snapshot = {
          at: next.at,
          totalSessions: next.totalSessions,
          unreadSessions: next.unreadSessions,
          activeSessions: next.activeSessions,
          active: next.active ? {
            dialogId: next.active.dialogId,
            nickname: next.active.nickname,
            lastMessage: next.active.lastMessage,
            lastMessageAt: next.active.lastMessageAt,
          } : null,
        }
        this.imHistory.push(snapshot)
        if (this.imHistory.length > 100) this.imHistory.splice(0, this.imHistory.length - 100)
        if (previous) {
          if (next.unreadSessions > previous.unreadSessions) {
            this.imEvents.push({
              at: next.at,
              type: 'unread',
              from: previous.unreadSessions,
              to: next.unreadSessions,
            })
          }
          const prevSessions = new Map((previous.sessions || []).map(item => [String(item.dialogId), item]))
          const seenDialogs = new Set()
          for (const session of next.sessions || []) {
            const prev = prevSessions.get(String(session.dialogId))
            const isNewMessage = !prev || Number(session.lastMessageAt) > Number(prev.lastMessageAt)
            if (!isNewMessage || seenDialogs.has(String(session.dialogId))) continue
            seenDialogs.add(String(session.dialogId))
            this.imEvents.push({
              at: next.at,
              type: 'message',
              dialogId: session.dialogId,
              nickname: session.nickname || session.title || '',
              lastMessage: session.lastMessage || '',
              lastMessageAt: session.lastMessageAt || 0,
            })
          }
        }
        if (this.imEvents.length > 50) this.imEvents.splice(0, this.imEvents.length - 50)
      } else {
        this.imSummary = { at: now(), error: String(value?.error || 'IM summary failed') }
      }
      this.publish()
      this.collectImMessages().catch(() => {})
      return this.imSummary
    } finally {
      if (temporary) {
        try {
          connection?.close()
        } catch {}
      }
    }
  }

  /** 只读抓取当前打开会话的最近消息（DOM 法；不发送、不改已读）。 */
  async collectImMessages() {
    if (this.state !== 'running' || this.im.status !== 'ready' || this.closing) return null
    let connection = this.imDataCdp || this.imCdp
    let temporary = false
    try {
      if (!connection) {
        const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/list`)
        if (!res.ok) throw new UserError(`读取 target 列表失败：HTTP ${res.status}`)
        const pages = await res.json()
        const targetInfo = (Array.isArray(pages) ? pages : []).find(item => item && item.type === 'page' && /imworkbench|im\/page/i.test(item.url || ''))
        if (!targetInfo?.webSocketDebuggerUrl) throw new UserError('未找到 IM target')
        connection = new CdpConnection(targetInfo.webSocketDebuggerUrl)
        await connection.connect(6000)
        temporary = true
      }
      await connection.send('Runtime.enable').catch(() => {})
      const expression = `(function () {
        var items = Array.from(document.querySelectorAll('.messageList_LPfPJx .message-item, .message-item'));
        var messages = [];
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          var textEl = item.querySelector('.im-card_text-message');
          var imgEl = item.querySelector('.im-card_image-message');
          var sysEl = item.querySelector('.im-card_event-message, .im-card_message-tips-container');
          var text = textEl ? (textEl.innerText || '').trim() : imgEl ? '[图片]' : sysEl ? (sysEl.innerText || '').trim() : '';
          if (!text) continue;
          var images = [];
          if (imgEl) {
            var imgs = imgEl.querySelectorAll('img');
            for (var ii = 0; ii < imgs.length; ii++) {
              var src = imgs[ii].currentSrc || imgs[ii].src || '';
              if (src) images.push(src);
            }
          }
          var timeEl = item.querySelector('.message-formattime');
          messages.push({
            direction: item.querySelector('.message-wrapper.right-message') || item.classList.contains('right-message') ? 'merchant' : 'customer',
            text: text.slice(0, 1000),
            time: timeEl ? (timeEl.innerText || '').trim() : '',
            kind: textEl ? 'text' : imgEl ? 'image' : 'event',
            unread: !!item.querySelector('.message-not-read'),
            images,
          });
        }
        var titleEl = document.querySelector('.userInfoContent_HZMPWL') || document.querySelector('.sender-nickname');
        return { title: titleEl ? (titleEl.innerText || '').trim().slice(0, 100) : '', messages: messages.slice(-80) };
      })()`
      const result = await connection.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      const value = result?.result?.value
      if (value && Array.isArray(value.messages)) {
        this.imMessages = {
          at: now(),
          title: typeof value.title === 'string' ? value.title : '',
          messages: value.messages,
        }
        await this.core.appendImMessages(this.store.id, this.imMessages.messages, 'scrape', { title: this.imMessages.title }).catch(() => {})
        for (const message of this.imMessages.messages) {
          if (Array.isArray(message.images) && message.images.length > 0) {
            message.images = await this.core.persistImImages(this.store.id, message.images).catch(() => [])
          }
        }
        this.publish()
      }
      return this.imMessages
    } finally {
      if (temporary) {
        try {
          connection?.close()
        } catch {}
      }
    }
  }

  /** 从聚合页发送一条文本到当前打开会话；仅测试门店，写后尝试读回验证。 */
  async sendImMessage(text, target = {}) {
    if (this.state !== 'running' || this.im.status !== 'ready' || this.closing) {
      throw new UserError('IM 未就绪，请先打开该店 IM 画面')
    }
    if (!this.core.isTestStore(this.store.id)) {
      throw new UserError('仅测试门店允许从聚合页发送 IM')
    }
    const value = typeof text === 'string' ? text.trim() : ''
    if (value === '') throw new UserError('回复内容不能为空')
    if (value.length > 1000) throw new UserError('回复内容不能超过 1000 字')
    const targetTitle = typeof target?.title === 'string' ? target.title.trim() : ''
    let connection = this.imDataCdp || this.imCdp
    let temporary = false
    try {
      if (!connection) {
        const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/list`)
        if (!res.ok) throw new UserError(`读取 target 列表失败：HTTP ${res.status}`)
        const pages = await res.json()
        const targetInfo = (Array.isArray(pages) ? pages : []).find(item => item && item.type === 'page' && /imworkbench|im\/page/i.test(item.url || ''))
        if (!targetInfo?.webSocketDebuggerUrl) throw new UserError('未找到 IM target')
        connection = new CdpConnection(targetInfo.webSocketDebuggerUrl)
        await connection.connect(8000)
        temporary = true
      }
      await connection.send('Runtime.enable').catch(() => {})
      const expression = `(async () => {
        try {
          const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 12; };
          const targetTitle = ${JSON.stringify(targetTitle)};
          if (targetTitle) {
            const targetNode = [...document.querySelectorAll('*')]
              .find((el) => el.children.length === 0 && (el.textContent || '').trim() === targetTitle);
            if (!targetNode) return { ok: false, error: '目标会话未找到，请先在原窗口确认' };
            let clickable = targetNode;
            for (let i = 0; i < 5 && clickable; i += 1) {
              if (clickable.getAttribute && (clickable.getAttribute('role') === 'button' || clickable.tagName === 'BUTTON' || /session|dialog|conversation|contact/i.test(String(clickable.className || '')))) break;
              clickable = clickable.parentElement;
            }
            (clickable || targetNode).click();
            await new Promise((resolve) => setTimeout(resolve, 650));
          }
          const editable = [...document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"], [role="textbox"]')]
            .filter((el) => visible(el) && !/顾客名|订单号|聊天记录/.test(el.getAttribute('placeholder') || ''))
            .sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
          if (!editable) return { ok: false, error: '未找到 IM 输入框，请先在单店打开一个会话' };
          editable.focus();
          if (editable.tagName === 'TEXTAREA' || editable.tagName === 'INPUT') {
            const setter = Object.getOwnPropertyDescriptor(editable.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value');
            if (setter && setter.set) setter.set.call(editable, ${JSON.stringify(value)});
            else editable.value = ${JSON.stringify(value)};
          } else {
            document.execCommand('selectAll', false, null);
            document.execCommand('insertText', false, ${JSON.stringify(value)});
          }
          editable.dispatchEvent(new Event('input', { bubbles: true }));
          editable.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 80));
          const buttons = [...document.querySelectorAll('button, [role="button"], [class*="send" i]')].filter((el) => visible(el));
          const sendButton = buttons.find((el) => /发送|send/i.test((el.innerText || el.getAttribute('aria-label') || '') || ''));
          if (sendButton) {
            sendButton.click();
            return { ok: true, method: 'button' };
          }
          const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true });
          editable.dispatchEvent(enter);
          return { ok: true, method: 'enter' };
        } catch (error) {
          return { ok: false, error: String(error) };
        }
      })()`
      const result = await connection.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      const outcome = result?.result?.value
      if (!outcome || outcome.ok !== true) {
        return { ok: false, error: outcome?.error || '发送失败', verified: false }
      }
      await new Promise((resolve) => setTimeout(resolve, 900))
      const messages = await this.collectImMessages().catch(() => null)
      const verified = Boolean(messages && Array.isArray(messages.messages)
        && messages.messages.slice(-5).some(item => typeof item.text === 'string' && item.text.includes(value)))
      return { ok: true, verified, method: outcome.method || 'unknown', at: now() }
    } finally {
      if (temporary) {
        try {
          connection?.close()
        } catch {}
      }
    }
  }

  async ensureImDataCdp() {
    if (this.imDataCdp) return this.imDataCdp
    const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/list`)
    if (!res.ok) throw new UserError(`读取 target 列表失败：HTTP ${res.status}`)
    const pages = await res.json()
    const targetInfo = (Array.isArray(pages) ? pages : []).find(item => item && item.type === 'page' && /imworkbench|im\/page/i.test(item.url || ''))
    if (!targetInfo?.webSocketDebuggerUrl) throw new UserError('未找到 IM target')
    const connection = new CdpConnection(targetInfo.webSocketDebuggerUrl)
    await connection.connect(8000)
    await connection.send('Page.enable')
    await connection.send('Runtime.enable')
    await connection.send('Runtime.addBinding', { name: '__dshImEvent' })
    connection.on('Runtime.bindingCalled', params => this.onImBinding(params))
    await connection.send('Runtime.evaluate', {
      expression: `(function () {
        try { if (window.__dshImObserver) window.__dshImObserver.disconnect() } catch (e) {}
        function emit(el) {
          if (!el || !el.classList || !el.classList.contains('message-item')) return;
          var textEl = el.querySelector('.im-card_text-message');
          var imgEl = el.querySelector('.im-card_image-message');
          var text = textEl ? (textEl.innerText || '').trim() : imgEl ? '[图片]' : '';
          if (!text) return;
          var timeEl = el.querySelector('.message-formattime');
          var images = [];
          if (imgEl) {
            var imgs = imgEl.querySelectorAll('img');
            for (var ii = 0; ii < imgs.length; ii++) {
              var src = imgs[ii].currentSrc || imgs[ii].src || '';
              if (src) images.push(src);
            }
          }
          var payload = {
            direction: el.querySelector('.message-wrapper.right-message') || el.classList.contains('right-message') ? 'merchant' : 'customer',
            text: text.slice(0, 1000),
            time: timeEl ? (timeEl.innerText || '').trim() : '',
            images: images,
          };
          try { window.__dshImEvent(JSON.stringify(payload)) } catch (e) {}
        }
        window.__dshImObserver = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i++) {
            var added = mutations[i].addedNodes || [];
            for (var j = 0; j < added.length; j++) {
              var node = added[j];
              if (!node || node.nodeType !== 1) continue;
              if (node.classList && node.classList.contains('message-item')) emit(node);
              var nested = node.querySelectorAll ? node.querySelectorAll('.message-item') : [];
              for (var k = 0; k < nested.length; k++) emit(nested[k]);
            }
          }
        });
        window.__dshImObserver.observe(document.body, { childList: true, subtree: true });
        return true;
      })()`,
      returnByValue: true,
    })
    this.imDataCdp = connection
    return connection
  }

  onImBinding(params) {
    if (!params || params.name !== '__dshImEvent' || typeof params.payload !== 'string') return
    let payload = null
    try {
      payload = JSON.parse(params.payload)
    } catch {}
    if (!payload || typeof payload.text !== 'string' || payload.text === '') return
    const at = now()
    const active = this.imSummary && this.imSummary.active ? this.imSummary.active : null
    const last = this.imEvents[this.imEvents.length - 1]
    if (last && last.type === 'message' && last.lastMessage === payload.text && last.time === payload.time) return
    this.imEvents.push({
      at,
      type: 'message',
      dialogId: active && active.dialogId ? active.dialogId : 0,
      nickname: active ? (active.nickname || active.title || '') : '',
      lastMessage: payload.text,
      lastMessageAt: at,
      direction: payload.direction === 'merchant' ? 'merchant' : 'customer',
      time: typeof payload.time === 'string' ? payload.time : '',
      live: true,
    })
    if (this.imEvents.length > 50) this.imEvents.splice(0, this.imEvents.length - 50)
    this.publish()
    this.core.appendImMessages(this.store.id, [{
      direction: payload.direction === 'merchant' ? 'merchant' : 'customer',
      text: payload.text,
      time: typeof payload.time === 'string' ? payload.time : '',
      kind: Array.isArray(payload.images) && payload.images.length > 0 ? 'image' : 'text',
      unread: false,
      images: Array.isArray(payload.images) ? payload.images : [],
    }], 'live', {
      dialogId: active && active.dialogId ? active.dialogId : 0,
      nickname: active ? (active.nickname || active.title || '') : '',
    }).catch(() => {})
  }

  async ensureImCdp() {
    if (this.imCdp) return this.imCdp
    const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/list`)
    if (!res.ok) throw new UserError(`读取 target 列表失败：HTTP ${res.status}`)
    const pages = await res.json()
    const targetInfo = (Array.isArray(pages) ? pages : []).find(item => item && item.type === 'page' && /imworkbench|im\/page/i.test(item.url || ''))
    if (!targetInfo || !targetInfo.webSocketDebuggerUrl) throw new UserError('未找到 IM target 调试地址')
    const connection = new CdpConnection(targetInfo.webSocketDebuggerUrl)
    await connection.connect(8000)
    await connection.send('Page.enable')
    await connection.send('Runtime.enable')
    await connection.send('Emulation.setDeviceMetricsOverride', {
      width: this.core.viewport.width,
      height: this.core.viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    }).catch(() => {})
    connection.on('Page.screencastFrame', params => this.onImScreencastFrame(params))
    await connection.send('Page.startScreencast', {
      format: 'jpeg',
      quality: this.core.quality,
      maxWidth: this.core.viewport.width,
      maxHeight: this.core.viewport.height,
      everyNthFrame: 2,
    })
    this.imCdp = connection
    return connection
  }

  async stopImCdp() {
    if (!this.imCdp) return
    try {
      await this.imCdp.send('Page.stopScreencast')
    } catch {}
    try {
      this.imCdp.close()
    } catch {}
    this.imCdp = null
  }

  async inspectLogin(target = 'main') {
    const connection = target === 'im' && this.imCdp ? this.imCdp : this.cdp
    if (!connection) return { status: 'unknown', url: this.currentUrl, title: this.title, loginUrl: '' }
    try {
      const result = await connection.send('Runtime.evaluate', {
        expression: `(function(){
          const text = document.body ? (document.body.innerText || '') : '';
          const hasPassword = Boolean(document.querySelector('input[type="password"]'));
          const hasLoginText = /登录|账号登录|扫码登录|密码登录|手机号登录/.test(text.slice(0, 6000));
          return { url: location.href || '', title: document.title || '', hasPassword, hasLoginText, text: text.slice(0, 400) };
        })()`,
        returnByValue: true,
        timeout: 15000,
      })
      const value = result?.result?.value || {}
      const url = String(value.url || this.currentUrl || '')
      const title = String(value.title || this.title || '')
      const loggedOut = this.isLoginUrl(url) || (value.hasPassword === true && value.hasLoginText === true)
      return {
        status: loggedOut ? 'login_required' : 'logged_in',
        url,
        title,
        loginUrl: loggedOut ? url : '',
        evidence: loggedOut ? 'login-url-or-password-form' : 'session-page',
      }
    } catch (error) {
      return { status: 'unknown', url: this.currentUrl, title: this.title, loginUrl: '', error: String(error?.message || error) }
    }
  }

  async focus(target = 'main', url = '', identity = null) {
    if (this.state === 'running' && (!this.cdp || this.cdp.closed)) {
      await this.core.ensureSessionCdp(this.store.id)
    }
    if (this.state !== 'running' || !this.cdp) throw new UserError('店铺浏览器未运行，请先启动店铺')
    if (url) await this.navigate(url)
    if (target === 'im') {
      await this.activateTarget('im')
      if (this.imCdp) await this.imCdp.send('Page.bringToFront').catch(() => {})
    } else {
      await this.activateTarget('main')
      await this.cdp.send('Page.bringToFront').catch(() => {})
    }
    await this.refreshTitle().catch(() => {})
    const overlay = identity ? await this.showIdentity(identity) : false
    return { activeTarget: this.activeTarget, overlay, login: await this.inspectLogin(this.activeTarget) }
  }

  async showIdentity(identity) {
    if (!this.cdp || !identity) return false
    const text = [
      '当班 · ' + String(identity.logicalPid || identity.storeId || ''),
      String(identity.name || '').trim(),
      '平台：' + String(identity.platformLabel || identity.platform || '') + (identity.platformStoreId ? ' · 门店ID ' + String(identity.platformStoreId) : ''),
      identity.accountName ? '账号：' + String(identity.accountName) : '',
      identity.physicalStoreName ? '发货门店：' + String(identity.physicalStoreName) : '',
      identity.brandName ? '品牌：' + String(identity.brandName) : '',
    ].filter(Boolean).join('\n')
    const payload = JSON.stringify({ text, color: identity.color || '#c2a06b' })
    const expression = `(function(){
      try {
        var old=document.getElementById('__dsh_store_identity__');
        if(old) old.remove();
        var meta=${payload};
        var el=document.createElement('div');
        el.id='__dsh_store_identity__';
        el.setAttribute('data-dsh-store-badge','1');
        el.textContent=meta.text;
        el.style.cssText='position:fixed;top:12px;right:12px;z-index:2147483647;max-width:360px;padding:10px 14px;border-radius:10px;background:#0e1118e8;color:#ede7dc;font:12px/1.55 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;white-space:pre-wrap;border:1px solid '+meta.color+';box-shadow:0 8px 28px #0008;pointer-events:none;';
        (document.body||document.documentElement).appendChild(el);
        setTimeout(function(){ try{ el.style.transition='opacity .4s'; el.style.opacity='0'; setTimeout(function(){ try{el.remove()}catch(e){} },500); }catch(e){} }, 120000);
        return true;
      } catch(e) { return false; }
    })()`
    const result = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true, timeout: 10000 }).catch(() => null)
    return result?.result?.value === true
  }

  async activateTarget(target = 'main') {
    if (target !== 'main' && target !== 'im') throw new UserError('target 只能是 main 或 im')
    if (target === 'main') {
      await this.stopImCdp()
      this.layout = 'single'
      this.activeTarget = 'main'
      await this.startMainScreencast().catch(() => {})
      await this.emitTargetScreenshot(this.cdp)
      this.publish()
      return this.publicState()
    }
    await this.ensureImTarget()
    if (this.im.status !== 'ready') throw new UserError(this.im.lastError || 'IM target 未就绪')
    const connection = await this.ensureImCdp()
    await this.cdp.send('Page.stopScreencast').catch(() => {})
    this.layout = 'single'
    this.activeTarget = 'im'
    await this.emitTargetScreenshot(connection)
    this.publish()
    return this.publicState()
  }

  async setSplit(enabled) {
    if (!enabled) {
      await this.stopImCdp()
      this.layout = 'single'
      this.activeTarget = 'main'
      await this.startMainScreencast().catch(() => {})
      await this.emitTargetScreenshot(this.cdp)
      this.publish()
      return this.publicState()
    }
    await this.ensureImTarget()
    if (this.im.status !== 'ready') throw new UserError(this.im.lastError || 'IM target 未就绪')
    await this.ensureImCdp()
    await this.startMainScreencast().catch(() => {})
    this.layout = 'split'
    this.activeTarget = 'main'
    this.publish()
    return this.publicState()
  }

  async refreshTitle() {
    if (!this.cdp) return
    const result = await this.cdp.send('Runtime.evaluate', {
      expression: '({ title: document.title || "", url: location.href || "" })',
      returnByValue: true,
    })
    const value = result?.result?.value
    if (value && typeof value === 'object') {
      if (typeof value.title === 'string') this.title = value.title
      if (typeof value.url === 'string' && !value.url.startsWith('about:')) this.currentUrl = value.url
      this.publish()
    }
  }

  /** 防抖刷新标题：导航/BFCache 恢复后页面事件未必触发 load，但标题需要跟上。 */
  scheduleTitleRefresh() {
    if (this.titleTimer) clearTimeout(this.titleTimer)
    this.titleTimer = setTimeout(() => {
      this.titleTimer = null
      this.refreshTitle().catch(() => {})
    }, 500)
    if (typeof this.titleTimer.unref === 'function') this.titleTimer.unref()
  }

  async navigate(url) {
    if (!isHttpUrl(url)) throw new UserError('店铺地址必须是 http/https URL')
    if (!this.cdp) throw new UserError('浏览器尚未启动')
    await this.cdp.send('Page.navigate', { url })
    this.currentUrl = url
    this.publish()
    return this.publicState()
  }

  async reload() {
    if (!this.cdp) throw new UserError('浏览器尚未启动')
    await this.cdp.send('Page.reload', { ignoreCache: true })
    return this.publicState()
  }

  async back() {
    if (!this.cdp) throw new UserError('浏览器尚未启动')
    const history = await this.cdp.send('Page.getNavigationHistory')
    if (!history || !Array.isArray(history.entries)) return this.publicState()
    const index = history.currentIndex
    if (typeof index !== 'number' || index <= 0) return this.publicState()
    await this.cdp.send('Page.navigateToHistoryEntry', { entryId: history.entries[index - 1].id })
    return this.publicState()
  }

  async dispatchInput(event) {
    if (!this.cdp) throw new UserError('浏览器尚未启动')
    const requested = event.target === 'im' || event.target === 'main' ? event.target : this.activeTarget
    const cdp = requested === 'im' && this.imCdp ? this.imCdp : this.cdp
    const modifiers = modifierBits(event.modifiers)
    if (event.type === 'mouse') {
      const action = event.action === 'down' ? 'mousePressed' : event.action === 'up' ? 'mouseReleased' : 'mouseMoved'
      const button = normalizeButton(event.button)
      const point = clampPoint(event, this.lastMeta)
      await cdp.send('Input.dispatchMouseEvent', {
        type: action,
        x: point.x,
        y: point.y,
        button,
        buttons: action === 'mousePressed' ? buttonMask(button) : 0,
        clickCount: action === 'mouseMoved' ? 0 : Math.max(1, Number(event.clickCount) || 1),
        modifiers,
      })
      return
    }
    if (event.type === 'wheel') {
      const point = clampPoint(event, this.lastMeta)
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: point.x,
        y: point.y,
        deltaX: Number(event.deltaX) || 0,
        deltaY: Number(event.deltaY) || 0,
        modifiers,
      })
      return
    }
    if (event.type === 'key') {
      const key = typeof event.key === 'string' ? event.key : ''
      const code = typeof event.code === 'string' ? event.code : ''
      const keyCode = Number(event.keyCode) || 0
      const text = typeof event.text === 'string' ? event.text : ''
      const down = event.action !== 'up'
      const type = down ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp'
      const params = {
        type,
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        modifiers,
      }
      if (down && text) {
        params.text = text
        params.unmodifiedText = text
      }
      await cdp.send('Input.dispatchKeyEvent', params)
      return
    }
    if (event.type === 'text') {
      const text = typeof event.text === 'string' ? event.text : ''
      if (text) await cdp.send('Input.insertText', { text })
    }
  }

  startCookiePersistTimer() {
    if (this.cookieTimer) return
    // 部分商家后台登录后下发的是「会话型 cookie」（无 expires），Chromium 重启即丢。
    // 这里定期把会话 cookie 续期为 30 天持久 cookie，保证「重启后仍保持登录」。
    this.cookieTimer = setInterval(() => {
      this.persistSessionCookies().catch(() => {})
    }, 45_000)
    if (typeof this.cookieTimer.unref === 'function') this.cookieTimer.unref()
    // 登录通常发生在页面加载之后，首次延迟一段时间再转换一次
    setTimeout(() => this.persistSessionCookies().catch(() => {}), 12_000).unref?.()
  }

  stopCookiePersistTimer() {
    if (!this.cookieTimer) return
    clearInterval(this.cookieTimer)
    this.cookieTimer = null
  }

  /**
   * 把当前 profile 中的会话型 cookie 续期成持久 cookie。
   * @returns {Promise<{converted: number, total: number}>}
   */
  async persistSessionCookies() {
    if (!this.cdp || this.state !== 'running') return { converted: 0, total: 0 }
    let cookies
    try {
      const result = await this.cdp.send('Network.getAllCookies')
      cookies = Array.isArray(result?.cookies) ? result.cookies : []
    } catch {
      return { converted: 0, total: 0 }
    }
    const expires = Math.floor(now() / 1000) + 30 * 24 * 3600
    let converted = 0
    for (const cookie of cookies) {
      if (!cookie || !cookie.session || !cookie.name) continue
      const params = {
        name: cookie.name,
        value: cookie.value ?? '',
        path: cookie.path || '/',
        secure: Boolean(cookie.secure),
        httpOnly: Boolean(cookie.httpOnly),
        expires,
      }
      if (cookie.domain) params.domain = cookie.domain
      if (cookie.sameSite) params.sameSite = cookie.sameSite
      if (cookie.partitionKey) params.partitionKey = cookie.partitionKey
      try {
        const outcome = await this.cdp.send('Network.setCookie', params)
        if (outcome?.success !== false) converted += 1
      } catch {}
    }
    return { converted, total: cookies.length }
  }

  fail(message) {
    this.state = 'error'
    this.error = message
    this.publish()
    this.core.emitState(this)
  }

  clearImTimer() {
    if (this.im.timer) {
      clearTimeout(this.im.timer)
      this.im.timer = null
    }
  }

  isLoginUrl(url = this.currentUrl) {
    const value = String(url || '')
    if (/login|signin|passport|login_gw/i.test(value)) return true
    return /登录/.test(this.title || '')
  }

  handleImNavigation() {
    if (!IM_URLS[this.store.platform]) {
      this.im.status = 'not_supported'
      this.publish()
      return
    }
    if (this.isLoginUrl()) {
      this.clearImTimer()
      if (this.im.status !== 'inactive') {
        this.im.status = 'inactive'
        this.im.lastError = ''
        this.publish()
      }
      return
    }
    if (this.state === 'running' && this.im.status !== 'ready' && this.im.status !== 'ensuring') {
      this.scheduleImEnsure(1200)
    }
  }

  scheduleImEnsure(delayMs = 1500) {
    if (!IM_URLS[this.store.platform]) {
      this.im.status = 'not_supported'
      this.publish()
      return
    }
    if (this.state !== 'running' || this.closing) return
    if (this.im.status === 'ready' || this.im.status === 'ensuring') return
    this.clearImTimer()
    const delay = Math.max(200, Math.min(60000, Number(delayMs) || 1500))
    this.im.timer = setTimeout(() => {
      this.im.timer = null
      this.ensureImTarget().catch(error => log('ensure im failed', error))
    }, delay)
  }

  /**
   * P0：登录后自动 ensure 一个 IM 工作台 target，绑定到当前店铺。
   * 只做 target 发现/创建/登记；不渲染画面、不发消息、不自动已读。
   */
  async ensureImTarget() {
    if (this.im.checking || this.state !== 'running' || this.closing) return
    const imUrl = IM_URLS[this.store.platform]
    if (!imUrl) {
      this.im.status = 'not_supported'
      this.publish()
      return
    }
    if (this.isLoginUrl()) return
    this.clearImTimer()
    this.im.checking = true
    this.im.status = 'ensuring'
    this.im.lastError = ''
    this.publish()
    try {
      const isImTarget = target => target && target.type === 'page' && /imworkbench|im\/page/i.test(target.url || '')
      const listPages = async () => {
        const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/list`)
        if (!res.ok) throw new UserError(`读取浏览器 target 列表失败：HTTP ${res.status}`)
        const list = await res.json()
        return Array.isArray(list) ? list : []
      }
      let pages = await listPages()
      let imTarget = pages.find(isImTarget)
      if (imTarget && this.isLoginUrl(imTarget.url)) {
        this.im.targetId = imTarget.id || ''
        this.im.url = imTarget.url || ''
        this.im.title = imTarget.title || ''
        throw new UserError('IM 登录态失效（页面被重定向到登录页）')
      }
      if (!imTarget) {
        // 用主页面 window.open 打开 IM：等同于用户点击入口，避免直接 Target.createTarget 在 headless 下导致浏览器退出。
        await this.cdp.send('Runtime.evaluate', {
          expression: `(function () { window.open(${JSON.stringify(imUrl)}, '_blank'); return true })()`,
          userGesture: true,
          awaitPromise: false,
          returnByValue: true,
        })
        await sleep(900)
        for (let attempt = 0; attempt < 20 && !imTarget; attempt += 1) {
          pages = await listPages()
          imTarget = pages.find(isImTarget)
          if (!imTarget) await sleep(400)
        }
      }
      if (!imTarget) throw new UserError('IM 页面未打开（可能被浏览器拦截）')
      this.im.status = 'ready'
      this.im.targetId = imTarget.id || imTarget.targetId || ''
      this.im.url = imTarget.url || imUrl
      this.im.title = imTarget.title || ''
      this.im.activatedAt = now()
      this.im.attempts = 0
      this.startImSummaryTimer()
      this.collectImSummary().catch(() => {})
      this.ensureImDataCdp().catch(() => {})
    } catch (error) {
      this.im.attempts += 1
      this.im.status = 'error'
      this.im.lastError = error instanceof Error ? error.message : String(error)
      if (this.im.attempts < 3 && this.state === 'running' && !this.closing) {
        const retryDelay = [5000, 15000, 60000][Math.min(this.im.attempts - 1, 2)]
        this.scheduleImEnsure(retryDelay)
      }
    } finally {
      this.im.checking = false
      this.publish()
    }
  }

  async stop() {
    this.closing = true
    this.error = null
    this.stopCookiePersistTimer()
    this.clearImTimer()
    this.im.status = 'inactive'
    this.im.targetId = ''
    this.im.url = ''
    this.im.title = ''
    this.im.activatedAt = 0
    this.im.lastError = ''
    this.im.attempts = 0
    this.stopImSummaryTimer()
    this.imSummary = null
    this.imHistory = []
    this.imEvents = []
    this.imMessages = null
    this.imArchives = new Map()
    this.imArchiveTimers = new Map()
    this.activeTarget = 'main'
    this.layout = 'single'
    this.lastImFrame = null
    this.lastImMeta = { width: 0, height: 0, at: 0 }
    if (this.imCdp) {
      try {
        this.imCdp.close()
      } catch {}
      this.imCdp = null
    }
    if (this.imDataCdp) {
      try {
        this.imDataCdp.close()
      } catch {}
      this.imDataCdp = null
    }
    // 关闭前把会话 cookie 落成持久 cookie（登录态记忆的关键一步）。
    // 必须在 state 改为 stopped 之前执行：persistSessionCookies 只在 running 状态下工作。
    await this.persistSessionCookies().catch(() => {})
    this.state = 'stopped'
    if (this.titleTimer) {
      clearTimeout(this.titleTimer)
      this.titleTimer = null
    }
    await this.gracefulClose()
    this.cdp?.close()
    this.cdp = null
    this.lastFrame = null
    this.lastMeta = { width: 0, height: 0, at: 0 }
    this.pid = null
    this.debugPort = null
    this.startedAt = 0
    this.publish()
    this.core.emitState(this)
    this.closing = false
    return this.publicState()
  }

  async gracefulClose() {
    const proc = this.proc
    const browserWsPath = this.browserWsPath
    const port = this.debugPort
    if (proc && browserWsPath && port) {
      try {
        const connection = new CdpConnection(wsUrl(port, browserWsPath))
        await connection.connect(3000)
        await connection.send('Browser.close').catch(() => {})
        connection.close()
      } catch {}
    }
    if (proc) {
      const exited = await this.waitForExit(3000)
      if (!exited) await this.forceKill()
    }
    this.proc = null
    this.browserWsPath = null
  }

  async waitForExit(timeoutMs) {
    const proc = this.proc
    if (!proc) return true
    if (proc.exitCode !== null) return true
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  async forceKill() {
    const pid = this.pid
    if (!pid) return
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 })
    } catch {}
    await this.waitForExit(3000)
    this.proc = null
    this.pid = null
    this.core.untrackRuntime(this.store.id)
  }

  async clearData() {
    await this.stop()
    // 删除整个 profile 目录（登录态、cookie、缓存全部清除）
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fsp.rm(this.profileDir, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 4) throw error
        await sleep(300)
      }
    }
    await fsp.mkdir(this.profileDir, { recursive: true })
    return this.launch()
  }

  dispose() {
    // 插件卸载/重载属于主动关闭：标记 closing，避免进程退出被记录成「意外退出」错误态。
    this.closing = true
    this.stopCookiePersistTimer()
    this.clearImTimer()
    this.im.status = 'inactive'
    this.stopImSummaryTimer()
    this.imSummary = null
    this.imHistory = []
    this.imEvents = []
    this.imMessages = null
    this.imArchives = new Map()
    this.imArchiveTimers = new Map()
    this.activeTarget = 'main'
    this.layout = 'single'
    this.lastImFrame = null
    this.lastImMeta = { width: 0, height: 0, at: 0 }
    if (this.imCdp) {
      try {
        this.imCdp.close()
      } catch {}
      this.imCdp = null
    }
    if (this.imDataCdp) {
      try {
        this.imDataCdp.close()
      } catch {}
      this.imDataCdp = null
    }
    if (this.titleTimer) {
      clearTimeout(this.titleTimer)
      this.titleTimer = null
    }
    return this.persistSessionCookies()
      .catch(() => {})
      .then(() => this.gracefulClose().catch(error => log('dispose failed', error)))
      .then(() => {
        this.closing = false
      })
  }
}

function modifierBits(modifiers) {
  if (!modifiers || typeof modifiers !== 'object') return 0
  let bits = 0
  if (modifiers.alt) bits |= 1
  if (modifiers.ctrl) bits |= 2
  if (modifiers.meta) bits |= 4
  if (modifiers.shift) bits |= 8
  return bits
}

function normalizeButton(button) {
  if (button === 'right') return 'right'
  if (button === 'middle') return 'middle'
  return 'left'
}

function buttonMask(button) {
  if (button === 'right') return 2
  if (button === 'middle') return 4
  return 1
}

function clampPoint(event, viewport) {
  const x = Number(event.x)
  const y = Number(event.y)
  const width = (viewport && viewport.width) || DEFAULT_VIEWPORT.width
  const height = (viewport && viewport.height) || DEFAULT_VIEWPORT.height
  return {
    x: Math.max(0, Math.min(width - 1, Number.isFinite(x) ? x : 0)),
    y: Math.max(0, Math.min(height - 1, Number.isFinite(y) ? y : 0)),
  }
}

// ---------------------------------------------------------------------------
// WallCore
// ---------------------------------------------------------------------------

export class WallCore {
  /**
   * @param {{dataDir?: string, headless?: boolean, quality?: number, browserPath?: string}} options
   */
  constructor(options = {}) {
    const rawDataDir = String(options.dataDir || process.env.MERCHANT_WALL_DATA_DIR || '').trim()
    this.dataDir = rawDataDir
      ? path.resolve(rawDataDir.replace(/^~(?=$|[\\/])/, os.homedir()))
      : defaultDataDir()
    this.productStore = new ProductStore(path.join(this.dataDir, 'product.db'))
    this.discountStore = new DiscountStore(path.join(this.dataDir, 'discount.db'))
    this.platformStore = new PlatformStore(path.join(this.dataDir, 'platform.db'))
    this.modelTelemetry = new ModelTelemetryStore(path.join(this.dataDir, 'model-telemetry.db'))
    this.uxTelemetry = new UxTelemetryStore(path.join(this.dataDir, 'ux-telemetry.db'))
    this.capabilities = new CapabilityKernel()
    this.capabilities.registerManifest(meituanManifest)
    this.actionLedger = new ActionLedger(path.join(this.dataDir, 'action-ledger.db'))
    this.basePrimitives = { count: 0, primitives: [] }
    this.baseSnapshot = null
    this.baseCategory = { count: 0, categories: [] }
    try {
      const adapterDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'adapters')
      this.basePrimitives = JSON.parse(fs.readFileSync(path.join(adapterDir, 'meituan-base-primitives.json'), 'utf8'))
      this.baseSnapshot = JSON.parse(fs.readFileSync(path.join(adapterDir, 'base-snapshot.json'), 'utf8'))
      this.baseCategory = JSON.parse(fs.readFileSync(path.join(adapterDir, 'base-category-structure.json'), 'utf8'))
    } catch {}
    this.headless = options.headless !== false
    this.quality = Number.isFinite(options.quality) ? Math.max(20, Math.min(90, options.quality)) : 58
    this.browserPathOverride = options.browserPath || process.env.DSH_MERCHANT_WALL_BROWSER || ''
    this.hostOrigin = typeof options.hostOrigin === 'string' ? options.hostOrigin.replace(/\/+$/, '') : ''
    // 可选：Harness 的凭据服务（密码优先存这里）；不可用时回退到本机 secrets.json
    this.credentials = options.credentials || null
    this.hasSecret = new Map()
    this.secretFallback = null
    this.viewport = { ...DEFAULT_VIEWPORT }
    this.userAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
    this.emitter = new EventEmitter()
    this.stores = []
    this.physicalStores = []
    this.platformIdPages = {}
    this.platformRecipes = {}
    this.nextPhysicalSeq = 1
    this.sessions = new Map()
    this.imArchives = new Map()
    this.imArchiveTimers = new Map()
    this.lock = Promise.resolve()
    this.storeFile = path.join(this.dataDir, 'stores.json')
    this.runtimeFile = path.join(this.dataDir, '.runtime.json')
    this.secretsFile = path.join(this.dataDir, 'secrets.json')
    this.collectionsDir = path.join(this.dataDir, 'collections')
    this.imArchiveDir = path.join(this.dataDir, 'im-message-history')
    this.imMediaDir = path.join(this.dataDir, 'im-media')
    this.productDir = path.join(this.dataDir, 'products')
    this.productAliasFile = path.join(this.dataDir, 'product-aliases.json')
    this.productSnapshotHistoryFile = path.join(this.dataDir, 'product-snapshot-history.json')
    this.productPlanFile = path.join(this.dataDir, 'product-plans.json')
    this.productSaveTemplateFile = path.join(this.dataDir, 'product-save-templates.json')
    this.productTemplateJobsFile = path.join(this.dataDir, 'product-template-jobs.json')
    this.productDraftFile = path.join(this.dataDir, 'product-drafts.json')
    this.productRecycleFile = path.join(this.dataDir, 'product-recycle.json')
    this.productActivityPlanFile = path.join(this.dataDir, 'product-activity-plans.json')
    this.discountHistoryFile = path.join(this.dataDir, 'discount-history.json')
    this.discountEffectFile = path.join(this.dataDir, 'discount-effects.json')
    this.promotionBudgetFile = path.join(this.dataDir, 'promotion-budget.json')
    this.promotionAdjustmentFile = path.join(this.dataDir, 'promotion-adjustments.json')
    this.promotionJobsFile = path.join(this.dataDir, 'promotion-jobs.json')
    this.capabilityGateFile = path.join(this.dataDir, 'capability-gate.json')
    this.productRuleFile = path.join(this.dataDir, 'product-rules.json')
    this.capabilityCertFile = path.join(this.dataDir, 'capability-cert.json')
    this.killSwitchFile = path.join(this.dataDir, 'kill-switch.json')
    this.alertFile = path.join(this.dataDir, 'alerts.json')
    this.testStoreIds = new Set()
    this.promotionDefaultStoreIds = []
    this.modelUsageDirs = []
    this.testStorePolicyFile = path.join(this.dataDir, 'test-store-policy.json')
    this.promotionConfigFile = path.join(this.dataDir, 'promotion-config.json')
    this.modelConfigFile = path.join(this.dataDir, 'model-telemetry-config.json')
    this.dailyAuditFile = path.join(this.dataDir, 'daily-audit.json')
    this.exportTemplateFile = path.join(this.dataDir, 'export-templates.json')
    this.exportTaskFile = path.join(this.dataDir, 'export-tasks.json')
    this.productWriteLogFile = path.join(this.dataDir, 'product-write-logs.json')
    this.productApprovalFile = path.join(this.dataDir, 'product-approvals.json')
    this.productApprovalArchiveFile = path.join(this.dataDir, 'product-approvals-archive.json')
    this.productBatchJobArchiveFile = path.join(this.dataDir, 'product-batch-jobs-archive.json')
    this.alertArchiveFile = path.join(this.dataDir, 'alerts-archive.json')
    this.productBatchJobsFile = path.join(this.dataDir, 'product-batch-jobs.json')
    this.contentBatchJobsFile = path.join(this.dataDir, 'product-content-jobs.json')
    this.productChangeSetFile = path.join(this.dataDir, 'product-change-sets.json')
    this.issueNoteFile = path.join(this.dataDir, 'product-issue-notes.json')
    this.productChangeSetJobsFile = path.join(this.dataDir, 'product-change-set-jobs.json')
    this.rbacFile = path.join(this.dataDir, 'rbac.json')
    this.categoryTreeFile = path.join(this.dataDir, 'category-tree.json')
    this.migrationCategoryMapFile = path.join(this.dataDir, 'migration-category-map.json')
    this.migrationJobsFile = path.join(this.dataDir, 'product-migration-jobs.json')
    this.accountCopyJobsFile = path.join(this.dataDir, 'account-copy-jobs.json')
    this.erpConfigFile = path.join(this.dataDir, 'erp-config.json')
    this.erpTenantsFile = path.join(this.dataDir, 'erp-tenants.json')
    this.erpToolsFile = path.join(this.dataDir, 'erp-mcp-tools.json')
    this.erpBridgeFile = path.join(this.dataDir, 'erp-bridge.json')
    this.erpBindingsFile = path.join(this.dataDir, 'erp-bindings.json')
    this.erpCapabilitiesFile = path.join(this.dataDir, 'erp-capabilities.json')
    this.syncJobs = new Map()
    this.syncJobSeq = 0
    this.financeJobs = new Map()
    this.financeJobsFile = path.join(this.dataDir, 'finance-jobs.json')
    this.bridgeJobsFile = path.join(this.dataDir, 'bridge-jobs.json')
    this.bridgeScheduleFile = path.join(this.dataDir, 'bridge-schedule.json')
    this.bridgeReportsDir = path.join(this.dataDir, 'bridge-reports')
    this.bridgeCostCacheFile = path.join(this.dataDir, 'bridge-cost-cache.json')
    this.bridgeBatchFile = path.join(this.dataDir, 'bridge-batches.json')
    this.batchTasks = new Map()
    this.batchSeq = 0
    this.batchTickRunning = false
    this.batchTimer = setInterval(() => {
      this.tickBatches().catch(error => log('batch tick failed', error))
    }, 2000)
    if (typeof this.batchTimer.unref === 'function') this.batchTimer.unref()
    this.bridgeSchedule = null
    this.bridgeSchedulerRunning = false
    this.bridgeScheduleTimer = setInterval(() => {
      this.checkBridgeSchedule().catch(error => log('bridge schedule tick failed', error))
    }, 60_000)
    if (typeof this.bridgeScheduleTimer.unref === 'function') this.bridgeScheduleTimer.unref()
    this.productPlanTimer = setInterval(() => {
      this.checkProductPlans().catch(error => log('product plan tick failed', error))
    }, 60_000)
    if (typeof this.productPlanTimer.unref === 'function') this.productPlanTimer.unref()
    this.productRuleTimer = setInterval(() => {
      this.checkProductRules().catch(error => log('product rule tick failed', error))
    }, 60_000)
    if (typeof this.productRuleTimer.unref === 'function') this.productRuleTimer.unref()
    this.productAlertTimer = setInterval(() => {
      this.scanProductAlerts().catch(error => log('product alert tick failed', error))
    }, 60_000)
    if (typeof this.productAlertTimer.unref === 'function') this.productAlertTimer.unref()
    this.promotionReading = false
    this.promotionLocks = new Map()
    this.promotionSnapshotTimer = setInterval(() => {
      this.capturePromotionSnapshots().catch(error => log('promotion snapshot tick failed', error))
    }, 60 * 60_000)
    if (typeof this.promotionSnapshotTimer.unref === 'function') this.promotionSnapshotTimer.unref()
    this.trafficDir = path.join(this.dataDir, 'traffic')
    this.trafficHistoryDir = path.join(this.dataDir, 'traffic-history')
    this.trafficScheduleFile = path.join(this.dataDir, 'traffic-schedule.json')
    this.persistTimer = null
    this.snapshotDir = path.join(this.dataDir, 'snapshots')
    this.hub = new WsHub(this)
    this.metrics = { upgrades: 0, upgradesRejected: 0, wsClients: 0, apiRequests: 0 }
    this.scheduleTimer = setInterval(() => {
      this.checkSchedules().catch(error => log('schedule tick failed', error))
    }, 60_000)
    if (typeof this.scheduleTimer.unref === 'function') this.scheduleTimer.unref()
    this.scheduleRunning = false
    this.trafficScheduleTimer = setInterval(() => {
      this.checkTrafficSchedule().catch(error => log('traffic schedule tick failed', error))
    }, 60_000)
    if (typeof this.trafficScheduleTimer.unref === 'function') this.trafficScheduleTimer.unref()
    this.trafficScheduleRunning = false
    this.ready = this.init()
    this.startedAt = now()
    this.disposed = false
  }

  async init() {
    await fsp.mkdir(path.join(this.dataDir, 'profiles'), { recursive: true })
    await fsp.mkdir(this.collectionsDir, { recursive: true })
    await fsp.mkdir(this.bridgeReportsDir, { recursive: true })
    await this.loadStores()
    await this.loadLocalPolicies()
    await this.syncSecretFlags()
    await this.loadSyncJobs()
    await this.loadFinanceJobs()
    await this.loadBatches()
    await this.recoverInterruptedChangeSetJobs()
    await this.loadBridgeSchedule()
    this.productStore.syncFromDir(this.productDir, file => JSON.parse(fs.readFileSync(file, 'utf8')))
    await this.reapStaleBrowsers()
  }

  // ---- persistence -------------------------------------------------------

  async loadLocalPolicies() {
    const readJson = async file => JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    try {
      const policy = await readJson(this.testStorePolicyFile)
      this.testStoreIds = new Set((Array.isArray(policy?.testStoreIds) ? policy.testStoreIds : []).map(String))
    } catch { this.testStoreIds = new Set() }
    try {
      const config = await readJson(this.promotionConfigFile)
      this.promotionDefaultStoreIds = (Array.isArray(config?.defaultStoreIds) ? config.defaultStoreIds : []).map(String)
    } catch { this.promotionDefaultStoreIds = [] }
    try {
      const config = await readJson(this.modelConfigFile)
      this.modelUsageDirs = (Array.isArray(config?.usageDirs) ? config.usageDirs : []).map(String)
    } catch { this.modelUsageDirs = [] }
  }

  async loadStores() {
    try {
      const text = await fsp.readFile(this.storeFile, 'utf8')
      const parsed = JSON.parse(text)
      const stores = Array.isArray(parsed?.stores) ? parsed.stores : []
      this.physicalStores = (Array.isArray(parsed?.physicalStores) ? parsed.physicalStores : [])
        .filter(store => store && typeof store.id === 'string')
        .map((store, index) => normalizePhysicalStore(store, index))
      this.platformIdPages = normalizePlatformIdPages(parsed?.platformIdPages)
      this.platformRecipes = normalizeRecipeOverrides(parsed?.platformRecipes)
      const physicalIds = new Set(this.physicalStores.map(store => store.id))
      this.stores = stores
        .filter(store => store && typeof store.id === 'string' && typeof store.url === 'string')
        .map((store, index) => ({
          id: store.id,
          seq: Number.isInteger(store.seq) ? store.seq : index + 1,
          logicalPid: typeof store.logicalPid === 'string' ? store.logicalPid : logicalPidOf(Number.isInteger(store.seq) ? store.seq : index + 1),
          name: typeof store.name === 'string' && store.name ? store.name : `店铺 ${index + 1}`,
          platform: typeof store.platform === 'string' ? store.platform : 'custom',
          url: store.url,
          color: typeof store.color === 'string' ? store.color : colorFor(index),
          autoStart: store.autoStart !== false,
          brandName: typeof store.brandName === 'string' ? store.brandName : '',
          platformStoreId: typeof store.platformStoreId === 'string' ? store.platformStoreId : '',
          schedule: normalizeSchedule(store.schedule),
          physicalStoreId: typeof store.physicalStoreId === 'string' && physicalIds.has(store.physicalStoreId) ? store.physicalStoreId : null,
          cdpPid: Number.isInteger(store.cdpPid) && store.cdpPid > 0 ? store.cdpPid : null,
          cdpPidAt: Number(store.cdpPidAt) || 0,
          cdpPidSource: typeof store.cdpPidSource === 'string' ? store.cdpPidSource : '',
          account: normalizeAccount(store.account),
          createdAt: Number(store.createdAt) || now(),
          lastUsedAt: Number(store.lastUsedAt) || 0,
        }))
      this.nextSeq = Math.max(
        Number(parsed?.nextSeq) || 1,
        ...this.stores.map(store => (Number.isInteger(store.seq) ? store.seq : 0) + 1),
        1,
      )
      this.nextPhysicalSeq = Math.max(
        Number(parsed?.nextPhysicalSeq) || 1,
        ...this.physicalStores.map(store => (Number.isInteger(store.seq) ? store.seq : 0) + 1),
        1,
      )
    } catch {
      this.stores = []
      this.physicalStores = []
      this.platformIdPages = {}
      this.platformRecipes = {}
      this.nextSeq = 1
      this.nextPhysicalSeq = 1
    }
  }

  persistSoon() {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persist().catch(error => log('persist failed', error))
    }, 250)
  }

  async persist() {
    const payload = {
      version: 2,
      nextSeq: this.nextSeq,
      nextPhysicalSeq: this.nextPhysicalSeq,
      stores: this.stores,
      physicalStores: this.physicalStores,
      platformIdPages: this.platformIdPages,
      platformRecipes: this.platformRecipes,
    }
    const tmp = `${this.storeFile}.tmp`
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8')
    await fsp.rename(tmp, this.storeFile)
  }

  // ---- runtime pid tracking（避免残留无窗口浏览器进程） --------------------

  async readRuntime() {
    try {
      const parsed = JSON.parse(await fsp.readFile(this.runtimeFile, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  trackRuntime(session) {
    if (!session.pid) return
    this.readRuntime()
      .then(runtime => {
        runtime[session.store.id] = { pid: session.pid, at: now() }
        return fsp.writeFile(this.runtimeFile, JSON.stringify(runtime), 'utf8')
      })
      .catch(() => {})
  }

  untrackRuntime(storeId) {
    this.readRuntime()
      .then(runtime => {
        delete runtime[storeId]
        return fsp.writeFile(this.runtimeFile, JSON.stringify(runtime), 'utf8')
      })
      .catch(() => {})
  }

  async reapStaleBrowsers() {
    if (process.platform !== 'win32') return
    const runtime = await this.readRuntime()
    for (const [storeId, entry] of Object.entries(runtime)) {
      const pid = Number(entry?.pid)
      if (!Number.isInteger(pid) || pid <= 0) continue
      try {
        const probe = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 8000,
        })
        const output = String(probe.stdout || '')
        if (!/(chrome|msedge|brave|chromium|avast|vivaldi)/i.test(output)) continue
        log('reaping stale browser', storeId, pid)
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 })
      } catch {}
    }
    try {
      await fsp.writeFile(this.runtimeFile, JSON.stringify({}), 'utf8')
    } catch {}
  }

  // ---- browser resolution ------------------------------------------------

  resolveBrowserPath() {
    if (this.browserPathOverride && fs.existsSync(this.browserPathOverride)) return this.browserPathOverride
    const detected = detectBrowser()
    if (detected.ok) {
      this.browserPathOverride = detected.path
      return detected.path
    }
    return null
  }

  browserInfo() {
    const detected = detectBrowser()
    const pathValue = this.browserPathOverride && fs.existsSync(this.browserPathOverride) ? this.browserPathOverride : detected.path
    return { ok: Boolean(pathValue), path: pathValue || null, candidates: detected.candidates }
  }

  // ---- store CRUD --------------------------------------------------------

  storeView(store) {
    const session = this.sessions.get(store.id)
    if (session) return { ...session.publicState(), testStore: this.isTestStore(store.id) }
    return {
      id: store.id,
      seq: store.seq,
      logicalPid: store.logicalPid,
      name: store.name,
      platform: store.platform,
      platformLabel: PLATFORM_LABELS[store.platform] || store.platform,
      url: store.url,
      color: store.color,
      autoStart: store.autoStart,
      profileDir: path.join(this.dataDir, 'profiles', store.id),
      state: 'stopped',
      error: null,
      pid: null,
      debugPort: null,
      title: '',
      currentUrl: '',
      frame: { width: 0, height: 0, at: 0 },
      lastUsedAt: store.lastUsedAt || 0,
      account: normalizeAccount(store.account),
      secretConfigured: this.hasSecret.get(store.id) === true,
      brandName: store.brandName || '',
      aliases: Array.isArray(store.aliases) ? store.aliases.slice() : [],
      physicalStoreId: store.physicalStoreId || null,
      platformStoreId: store.platformStoreId || '',
      testStore: this.isTestStore(store.id),
      cdpPid: Number.isInteger(store.cdpPid) && store.cdpPid > 0 ? store.cdpPid : null,
      cdpPidAt: Number(store.cdpPidAt) || 0,
      cdpPidSource: store.cdpPidSource || '',
      schedule: normalizeSchedule(store.schedule),
      im: { status: 'inactive', targetId: '', url: '', title: '', activatedAt: 0, lastError: '', attempts: 0 },
      activeTarget: 'main',
      layout: 'single',
      imEventFilter: normalizeImEventFilter(store.imEventFilter),
    }
  }

  listStores() {
    return this.stores.map(store => {
      const view = this.storeView(store)
      const physical = this.physicalStores.find(item => item.id === store.physicalStoreId)
      return {
        ...view,
        displayName: [view.name, physical?.name ? '发货:' + physical.name : '', view.platformStoreId ? 'ID:' + view.platformStoreId : ''].filter(Boolean).join(' · '),
        aliases: Array.isArray(store.aliases) ? store.aliases.slice() : [],
      }
    })
  }

  /** 每个渠道最近一次采集的精简视图：供「今日经营」汇总页使用，不返回原始 JSON。 */
  listLatestCollections() {
    const out = {}
    for (const store of this.stores) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(this.collectionsDir, `${store.id}.json`), 'utf8'))
        out[store.id] = {
          storeId: store.id,
          platform: typeof data.platform === 'string' ? data.platform : store.platform,
          at: Number(data.at) || 0,
          pages: (Array.isArray(data.pages) ? data.pages : []).map(page => ({
            id: page.id,
            name: page.name || page.id,
            error: typeof page.error === 'string' ? page.error : '',
            fields: (Array.isArray(page.fields) ? page.fields : [])
              .filter(field => field && typeof field.value === 'string' && field.value !== '')
              .map(field => ({ key: field.key, label: field.label || field.key, value: field.value })),
          })),
        }
      } catch {}
    }
    return out
  }

  findStore(id) {
    const store = this.stores.find(item => item.id === id)
    if (!store) throw new UserError(`店铺不存在：${id}`)
    return store
  }

  normalizeStoreQuery(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/[\s\-_·•|/\\]+/g, '')
      .replace(/美团|饿了么|淘宝闪购|京东|抖音|外卖|商家版|店铺|门店|店/g, '')
  }

  resolveStoreInput(input) {
    const query = String(input || '').trim()
    if (!query) return { store: null, candidates: [] }
    const direct = this.stores.find(store => store.id === query || store.logicalPid === query)
    if (direct) return { store: direct, matchedBy: 'id', candidates: [] }
    const normalized = this.normalizeStoreQuery(query)
    if (!normalized) return { store: null, candidates: [] }
    const scored = []
    for (const store of this.stores) {
      const physical = this.physicalStores.find(item => item.id === store.physicalStoreId)
      const fields = [
        ['name', store.name],
        ['brand', store.brandName],
        ['account', store.account?.loginName],
        ['platformStoreId', store.platformStoreId],
        ['physicalStore', physical?.name],
        ['id', store.id],
        ['logicalPid', store.logicalPid],
        ...(Array.isArray(store.aliases) ? store.aliases.map(alias => ['alias', alias]) : []),
      ]
      let best = 0
      let matchedBy = ''
      for (const [field, value] of fields) {
        const candidate = this.normalizeStoreQuery(value)
        if (!candidate) continue
        if (candidate === normalized) {
          if (100 > best) { best = 100; matchedBy = field }
        } else if (candidate.includes(normalized) || normalized.includes(candidate)) {
          const score = Math.min(candidate.length, normalized.length) >= 2 ? 60 : 20
          if (score > best) { best = score; matchedBy = field }
        }
      }
      if (best > 0) scored.push({ store, score: best, matchedBy })
    }
    scored.sort((a, b) => b.score - a.score)
    if (scored.length === 0) return { store: null, candidates: [] }
    const best = scored[0]
    const near = scored.filter(item => item.score >= best.score - 10)
    if (near.length > 1) {
      return {
        store: null,
        candidates: near.slice(0, 6).map(item => ({
          storeId: item.store.id,
          name: item.store.name,
          label: [item.store.name, item.store.brandName, item.store.platformStoreId].filter(Boolean).join(' · '),
          matchedBy: item.matchedBy,
          score: item.score,
        })),
      }
    }
    return { store: best.store, matchedBy: best.matchedBy, candidates: [] }
  }

  sessionFor(id) {
    const store = this.findStore(id)
    let session = this.sessions.get(store.id)
    if (!session) {
      session = new BrowserSession(this, store)
      this.sessions.set(store.id, session)
    }
    return session
  }

  async createStore(input) {
    await this.ready
    const name = typeof input?.name === 'string' && input.name.trim() ? input.name.trim() : ''
    const url = typeof input?.url === 'string' ? input.url.trim() : ''
    if (!isHttpUrl(url)) throw new UserError('店铺地址必须是 http/https URL')
    const platform = typeof input?.platform === 'string' && PLATFORM_LABELS[input.platform] ? input.platform : 'custom'
    const seq = this.nextSeq++
    const store = {
      id: `mw-${String(seq).padStart(2, '0')}`,
      seq,
      logicalPid: logicalPidOf(seq),
      name: name || `${PLATFORM_LABELS[platform] || '店铺'} ${pad2(seq)}`,
      platform,
      url,
      color: typeof input?.color === 'string' ? input.color : colorFor(seq),
      autoStart: input?.autoStart !== false,
      brandName: typeof input?.brandName === 'string' ? input.brandName.trim() : '',
      aliases: normalizeAliases(input?.aliases),
      platformStoreId: typeof input?.platformStoreId === 'string' ? input.platformStoreId.trim() : '',
      physicalStoreId: this.resolvePhysicalStoreId(input?.physicalStoreId),
      cdpPid: null,
      cdpPidAt: 0,
      cdpPidSource: '',
      schedule: normalizeSchedule(input?.schedule),
      imEventFilter: normalizeImEventFilter(input?.imEventFilter),
      account: normalizeAccount(input?.account),
      createdAt: now(),
      lastUsedAt: 0,
    }
    this.stores.push(store)
    await this.persist()
    this.sessionFor(store.id)
    this.emitInventory()
    return this.storeView(store)
  }

  async updateStore(id, patch) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessions.get(id)
    if (patch && typeof patch.name === 'string' && patch.name.trim()) store.name = patch.name.trim()
    if (patch && typeof patch.platform === 'string' && PLATFORM_LABELS[patch.platform]) store.platform = patch.platform
    if (patch && typeof patch.url === 'string' && patch.url.trim()) {
      if (!isHttpUrl(patch.url.trim())) throw new UserError('店铺地址必须是 http/https URL')
      store.url = patch.url.trim()
    }
    if (patch && typeof patch.color === 'string') store.color = patch.color
    if (patch && typeof patch.autoStart === 'boolean') store.autoStart = patch.autoStart
    if (patch && typeof patch.imEventFilter === 'string') store.imEventFilter = normalizeImEventFilter(patch.imEventFilter)
    if (patch && typeof patch.brandName === 'string') store.brandName = patch.brandName.trim()
    if (patch && Array.isArray(patch.aliases)) store.aliases = normalizeAliases(patch.aliases)
    if (patch && typeof patch.platformStoreId === 'string') store.platformStoreId = patch.platformStoreId.trim()
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'physicalStoreId')) {
      store.physicalStoreId = this.resolvePhysicalStoreId(patch.physicalStoreId)
    }
    await this.persist()
    if (session) {
      session.store = store
      this.emitState(session)
    }
    this.emitInventory()
    return this.storeView(store)
  }

  async setImEventFilter(id, direction) {
    await this.ready
    const store = this.findStore(id)
    store.imEventFilter = normalizeImEventFilter(direction)
    await this.persist()
    const session = this.sessions.get(id)
    if (session) {
      session.store = store
      this.emitState(session)
    }
    this.emitInventory()
    return this.storeView(store)
  }

  async deleteStore(id) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessions.get(id)
    if (session) {
      await session.stop().catch(() => {})
      this.sessions.delete(id)
    }
    await this.deleteSecret(id).catch(() => {})
    this.stores = this.stores.filter(item => item.id !== store.id)
    this.untrackRuntime(id)
    await this.persist()
    try {
      await fsp.rm(path.join(this.dataDir, 'profiles', store.id), { recursive: true, force: true })
    } catch {}
    this.emitInventory()
    return { ok: true }
  }

  // ---- physical stores（发货物理门店） ------------------------------------

  /** 校验并归一化渠道门店到物理门店的关联：空值/不存在的物理门店一律视为未绑定。 */
  resolvePhysicalStoreId(value) {
    if (typeof value !== 'string' || value.trim() === '') return null
    const id = value.trim()
    return this.physicalStores.some(store => store.id === id) ? id : null
  }

  physicalStoreView(store) {
    let channelCount = 0
    for (const channel of this.stores) {
      if (channel.physicalStoreId === store.id) channelCount += 1
    }
    return {
      id: store.id,
      seq: store.seq,
      name: store.name,
      address: store.address,
      contact: store.contact,
      phone: store.phone,
      remark: store.remark,
      channelCount,
      createdAt: store.createdAt,
      updatedAt: store.updatedAt,
    }
  }

  listPhysicalStores() {
    return this.physicalStores.map(store => this.physicalStoreView(store))
  }

  findPhysicalStore(id) {
    const store = this.physicalStores.find(item => item.id === id)
    if (!store) throw new UserError(`物理门店不存在：${id}`)
    return store
  }

  async createPhysicalStore(input) {
    await this.ready
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    if (!name) throw new UserError('物理门店名称不能为空')
    const seq = this.nextPhysicalSeq++
    const stamp = now()
    const store = normalizePhysicalStore({
      id: `ps-${String(seq).padStart(2, '0')}`,
      seq,
      name,
      address: input?.address,
      contact: input?.contact,
      phone: input?.phone,
      remark: input?.remark,
      createdAt: stamp,
      updatedAt: stamp,
    }, seq - 1)
    this.physicalStores.push(store)
    await this.persist()
    this.emitInventory()
    return this.physicalStoreView(store)
  }

  async updatePhysicalStore(id, patch) {
    await this.ready
    const store = this.findPhysicalStore(id)
    if (patch && typeof patch.name === 'string' && patch.name.trim()) store.name = patch.name.trim()
    for (const field of ['address', 'contact', 'phone', 'remark']) {
      if (patch && typeof patch[field] === 'string') store[field] = patch[field].trim()
    }
    store.updatedAt = now()
    await this.persist()
    this.emitInventory()
    return this.physicalStoreView(store)
  }

  /** 删除物理门店只解耦：关联的渠道门店保留，但 physicalStoreId 置空。 */
  async deletePhysicalStore(id) {
    await this.ready
    const store = this.findPhysicalStore(id)
    this.physicalStores = this.physicalStores.filter(item => item.id !== store.id)
    let unbound = 0
    for (const channel of this.stores) {
      if (channel.physicalStoreId === store.id) {
        channel.physicalStoreId = null
        unbound += 1
        const session = this.sessions.get(channel.id)
        if (session) {
          session.store = channel
          this.emitState(session)
        }
      }
    }
    await this.persist()
    this.emitInventory()
    return { ok: true, unboundChannels: unbound }
  }

  // ---- platform id page / clipboard --------------------------------------

  listPlatformIdPages() {
    const out = {}
    for (const [platform, page] of Object.entries(this.platformIdPages)) out[platform] = { ...page }
    return out
  }

  /** 把「当前页面」按平台记下来，作为该平台所有账号采集门店ID的固定入口。 */
  async rememberPlatformIdPage(id, url) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessions.get(id)
    const candidate = typeof url === 'string' && url.trim()
      ? url.trim()
      : (session && session.currentUrl ? session.currentUrl : store.currentUrl || store.url)
    if (!isHttpUrl(candidate)) throw new UserError('当前页面不是 http/https 地址，无法记录为门店ID采集页')
    const page = { url: candidate, updatedAt: now() }
    this.platformIdPages[store.platform] = page
    await this.persist()
    this.emitInventory()
    return { platform: store.platform, page }
  }

  async waitForDocumentReady(session, timeoutMs = 15000) {
    const started = now()
    while (now() - started < timeoutMs) {
      try {
        const result = await session.cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true })
        if (result?.result?.value === 'complete') return true
      } catch {}
      await sleep(250)
    }
    return false
  }

  /**
   * 导航到该平台登记的门店ID采集页，递归扫描同源 iframe 文本 / 输入值 / URL 参数，
   * 返回候选门店ID（不自动写入，由用户在 UI 选择后保存，避免误填）。
   */
  async capturePlatformId(id) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessionFor(id)
    if (session.state !== 'running' || !session.cdp) throw new UserError('店铺浏览器未运行，请先启动店铺')
    const page = this.platformIdPages[store.platform]
    const target = page && page.url ? page.url : (session.currentUrl || store.url)
    if (target && session.currentUrl !== target) {
      try {
        await session.navigate(target)
      } catch {}
      await this.waitForDocumentReady(session)
      await sleep(1200)
    }
    let value = {}
    // SPA + 多层 iframe 的页面往往在 readyState=complete 之后才渲染完门店信息，
    // 这里轮询扫描，直到出现候选或超时。
    const deadline = now() + 12000
    while (now() < deadline) {
      try {
        const result = await session.cdp.send('Runtime.evaluate', {
          expression: PLATFORM_ID_SCAN_SCRIPT,
          returnByValue: true,
          awaitPromise: true,
        })
        if (result?.exceptionDetails) throw new UserError(`页面脚本执行失败：${result.exceptionDetails.text || 'unknown'}`)
        value = result?.result?.value && typeof result.result.value === 'object' ? result.result.value : {}
        if (Array.isArray(value.candidates) && value.candidates.length > 0) break
      } catch (error) {
        if (error instanceof UserError) throw error
        // 导航/iframe 未就绪时的单次失败不终止，继续轮询。
        value = {}
      }
      await sleep(600)
    }
    return {
      platform: store.platform,
      pageUrl: page?.url || '',
      finalUrl: typeof value.finalUrl === 'string' ? value.finalUrl : session.currentUrl,
      candidates: Array.isArray(value.candidates) ? value.candidates : [],
    }
  }

  /** 读取该店浏览器里「当前选中/输入框选中」的文本，供前端写入系统剪贴板。 */
  async readClipboard(id) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessions.get(id)
    if (!session || session.state !== 'running' || !session.cdp) throw new UserError('店铺浏览器未运行，请先启动店铺')
    const result = await session.cdp.send('Runtime.evaluate', {
      expression: CLIPBOARD_READ_SCRIPT,
      returnByValue: true,
      awaitPromise: true,
    })
    if (result?.exceptionDetails) throw new UserError(`读取选中内容失败：${result.exceptionDetails.text || 'unknown'}`)
    const value = result?.result?.value && typeof result.result.value === 'object' ? result.result.value : {}
    return {
      text: typeof value.text === 'string' ? value.text : '',
      source: typeof value.source === 'string' ? value.source : '',
    }
  }

  // ---- collection recipes（可配置的页面采集配方） --------------------------

  getPlatformRecipes(platform) {
    const override = this.platformRecipes[platform]
    if (override && Array.isArray(override.pages) && override.pages.length > 0) return override
    return DEFAULT_PLATFORM_RECIPES[platform] || { pages: [] }
  }

  effectiveRecipes() {
    const out = {}
    for (const platform of Object.keys(DEFAULT_PLATFORM_RECIPES)) out[platform] = this.getPlatformRecipes(platform)
    for (const [platform, recipe] of Object.entries(this.platformRecipes)) out[platform] = recipe
    return out
  }

  async savePlatformRecipes(platform, recipes) {
    await this.ready
    const normalized = normalizeRecipeOverrides({ [platform]: recipes })[platform]
    if (!normalized) throw new UserError('配方格式不正确：需要 { pages: [...] }')
    this.platformRecipes[platform] = normalized
    await this.persist()
    return { platform, recipe: normalized }
  }

  /** 按平台配方依次采集多个页面（只读），结果落一份 latest 快照。 */
  async collectStore(id, options = {}) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessionFor(id)
    if (session.state !== 'running' || !session.cdp) throw new UserError('店铺浏览器未运行，请先启动店铺')
    const recipe = this.getPlatformRecipes(store.platform)
    const allPages = Array.isArray(recipe?.pages) ? recipe.pages : []
    if (allPages.length === 0) throw new UserError('该平台还没有配置采集配方')
    const wanted = Array.isArray(options.pageIds) && options.pageIds.length > 0 ? new Set(options.pageIds) : null
    const pages = allPages.filter(page => !wanted || wanted.has(page.id))
    if (pages.length === 0) throw new UserError('没有匹配的采集页面')
    const results = []
    for (const page of pages) {
      try {
        results.push(await this.collectRecipePage(session, page, options))
      } catch (error) {
        results.push({
          id: page.id,
          name: page.name || page.id,
          url: page.url || '',
          fields: [],
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const result = { storeId: store.id, platform: store.platform, at: now(), pages: results }
    await this.saveCollectionSnapshot(store.id, result)
    this.emitInventory()
    let appliedPlatformStoreId = null
    if (options.applyPlatformId === true) {
      for (const page of results) {
        const field = (page.fields || []).find(item => item.key === 'platformStoreId' && item.value)
        if (field) {
          store.platformStoreId = String(field.value)
          await this.persist()
          appliedPlatformStoreId = store.platformStoreId
          const current = this.sessions.get(store.id)
          if (current) this.emitState(current)
          this.emitInventory()
          break
        }
      }
    }
    return { ...result, appliedPlatformStoreId }
  }

  async collectRecipePage(session, page, options = {}) {
    const target = typeof page.url === 'string' && page.url ? page.url : session.currentUrl || ''
    const fieldsSpec = Array.isArray(page.fields) ? page.fields : []
    const wantNetwork = options.captureNetwork === true || fieldsSpec.some(field => field && field.layer === 'network')
    const networkPatterns = Array.isArray(page.networkPatterns) ? page.networkPatterns : []
    const captured = []
    let detach = null
    if (wantNetwork) {
      try {
        await session.cdp.send('Network.enable').catch(() => {})
      } catch {}
      detach = session.cdp.on('Network.responseReceived', params => {
        try {
          const response = params?.response
          if (!response || typeof response.url !== 'string') return
          if (!/json/i.test(response.mimeType || '')) return
          if (networkPatterns.length > 0 && !networkPatterns.some(pattern => safeRegexTest(pattern, response.url))) return
          if (captured.length >= 30 || captured.some(item => item.requestId === params.requestId)) return
          captured.push({ requestId: params.requestId, url: response.url, status: response.status })
        } catch {}
      })
    }
    try {
      // 网络采集必须触发一次新导航/重载，否则页面早已加载完，监听不到 XHR。
      if (target && (wantNetwork || session.currentUrl !== target)) {
        try {
          await session.navigate(target)
        } catch {}
      }
      const wait = page.wait && typeof page.wait === 'object' ? page.wait : {}
      const contains = typeof wait.contains === 'string' ? wait.contains : ''
      const timeoutMs = Number.isFinite(wait.timeoutMs)
        ? Math.max(3000, Math.min(60000, Math.round(wait.timeoutMs)))
        : 20000
      const started = now()
      while (now() - started < timeoutMs) {
        if (!contains || (await this.pageContains(session, contains))) break
        await sleep(500)
      }
      // 点击前置步骤（如打开平台消息抽屉）：必须在等待网络接口之前执行。
      await this.runRecipeSteps(session, page)
      if (wantNetwork) {
        // 页面文本可能早已存在（如侧栏菜单名），这里以「捕获到目标 JSON 接口」为准再继续。
        const networkDeadline = now() + 12000
        while (now() < networkDeadline) {
          const matched = networkPatterns.length === 0 || networkPatterns.every(pattern => captured.some(item => safeRegexTest(pattern, item.url)))
          if (matched) break
          await sleep(500)
        }
        await sleep(800)
      }
    } finally {
      // detach in the outer block after bodies are fetched
    }
    const bodies = []
    if (wantNetwork) {
      for (const item of captured) {
        try {
          const body = await session.cdp.send('Network.getResponseBody', { requestId: item.requestId })
          let json = null
          try {
            json = JSON.parse(body.body)
          } catch {}
          bodies.push({ ...item, json, text: typeof body.body === 'string' ? body.body : '' })
        } catch {}
      }
    }
    if (detach) detach()
    await sleep(600)
    const script = buildRecipeExtractScript({ fields: fieldsSpec })
    const result = await session.cdp.send('Runtime.evaluate', {
      expression: script,
      returnByValue: true,
      awaitPromise: true,
    })
    if (result?.exceptionDetails) throw new UserError(`采集「${page.name || page.id}」失败：${result.exceptionDetails.text || '脚本错误'}`)
    const value = result?.result?.value && typeof result.result.value === 'object' ? result.result.value : {}
    const fields = Array.isArray(value.fields) ? value.fields : []
    if (bodies.length > 0) {
      for (const field of fieldsSpec.filter(item => item && item.layer === 'network')) {
        upsertFieldResult(fields, field, extractFromNetworkBodies(field, bodies))
      }
    }
    const pageResult = {
      id: page.id,
      name: page.name || page.id,
      url: page.url || '',
      finalUrl: typeof value.finalUrl === 'string' ? value.finalUrl : session.currentUrl,
      fields,
    }
    if (options.captureNetwork === true) {
      pageResult.network = bodies.map(body => ({
        url: body.url,
        status: body.status,
        keys: body.json && typeof body.json === 'object' ? Object.keys(body.json).slice(0, 40) : [],
        preview: String(body.text).slice(0, 600),
      }))
    }
    const pagination = await this.runRecipePagination(session, page, value)
    if (pagination) pageResult.pagination = pagination
    return pageResult
  }

  /** 只读网络嗅探：记录页面在 waitMs 内发出的 JSON XHR/fetch，返回 URL/状态/顶层 keys/预览，用于编写配方。 */
  async networkSniff(id, options = {}) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessionFor(id)
    if (session.state !== 'running' || !session.cdp) throw new UserError('店铺浏览器未运行，请先启动店铺')
    const recipe = this.getPlatformRecipes(store.platform)
    const page = options.pageId ? (recipe.pages || []).find(item => item.id === options.pageId) : null
    const target = typeof options.url === 'string' && options.url
      ? options.url
      : (page && page.url) || session.currentUrl || store.url
    if (target && session.currentUrl !== target) {
      try {
        await session.navigate(target)
      } catch {}
      await this.waitForDocumentReady(session)
    }
    const duration = Number.isFinite(options.waitMs) ? Math.max(1000, Math.min(20000, Math.round(options.waitMs))) : 4000
    const captured = []
    let detach = null
    try {
      await session.cdp.send('Network.enable').catch(() => {})
    } catch {}
    detach = session.cdp.on('Network.responseReceived', params => {
      try {
        const response = params?.response
        if (!response || typeof response.url !== 'string') return
        if (!/json/i.test(response.mimeType || '')) return
        if (captured.length >= 40 || captured.some(item => item.requestId === params.requestId)) return
        captured.push({ requestId: params.requestId, url: response.url, status: response.status })
      } catch {}
    })
    // 强制触发一次加载，否则页面已就绪时不会产生新的 XHR。
    if (target) {
      try {
        await session.navigate(target)
      } catch {}
    }
    await sleep(duration)
    if (detach) detach()
    const responses = []
    for (const item of captured) {
      try {
        const body = await session.cdp.send('Network.getResponseBody', { requestId: item.requestId })
        let json = null
        try {
          json = JSON.parse(body.body)
        } catch {}
        responses.push({
          url: item.url,
          status: item.status,
          keys: json && typeof json === 'object' ? Object.keys(json).slice(0, 40) : [],
          preview: String(body.body || '').slice(0, 800),
          ...(options.includeBody === true ? { body: String(body.body || '').slice(0, 50000) } : {}),
        })
      } catch {}
    }
    return { storeId: store.id, url: session.currentUrl, at: now(), responses }
  }

  /** 执行配方前置点击步骤（只支持 click；用于打开抽屉/切 tab，不执行任意脚本）。 */
  async runRecipeSteps(session, page) {
    const steps = Array.isArray(page.steps) ? page.steps : []
    for (const step of steps) {
      if (!step || step.type !== 'click') continue
      await this.clickStep(session, step)
      const waitMs = Number.isFinite(Number(step.waitMs)) ? Math.max(200, Math.min(10000, Number(step.waitMs))) : 900
      await sleep(waitMs)
    }
  }

  async clickStep(session, step) {
    try {
      const result = await session.cdp.send('Runtime.evaluate', {
        expression: buildClickStepScript(step),
        returnByValue: true,
        awaitPromise: true,
      })
      return result?.result?.value?.ok === true
    } catch {
      return false
    }
  }

  async extractListPage(session, spec) {
    if (!spec || typeof spec.itemSelector !== 'string' || spec.itemSelector === '') return []
    try {
      const result = await session.cdp.send('Runtime.evaluate', {
        expression: buildListExtractScript(spec),
        returnByValue: true,
        awaitPromise: true,
      })
      return Array.isArray(result?.result?.value) ? result.result.value : []
    } catch {
      return []
    }
  }

  /**
   * 分页：点击“下一页”，重复字段提取与 DOM 列表提取。
   * 注意：网络层字段只取第一页；分页页的字段用文本/DOM 重新提取。
   */
  async runRecipePagination(session, page, firstValue) {
    const spec = page.pagination && typeof page.pagination === 'object' ? page.pagination : null
    if (!spec) return null
    const maxPages = Math.max(1, Math.min(30, Math.round(Number(spec.maxPages) || 1)))
    const next = spec.next && typeof spec.next === 'object' ? spec.next : {}
    const waitMs = Number.isFinite(Number(next.waitMs)) ? Math.max(300, Math.min(10000, Number(next.waitMs))) : 1200
    const fieldsSpec = Array.isArray(page.fields) ? page.fields.filter(field => field && field.layer !== 'network') : []
    const listSpec = spec.list && typeof spec.list === 'object' ? spec.list : null
    const pageFields = [{ page: 1, fields: Array.isArray(firstValue.fields) ? firstValue.fields : [] }]
    let listItems = []
    const dedupeKey = listSpec && typeof listSpec.dedupeKey === 'string' ? listSpec.dedupeKey : ''
    const seen = new Set()
    const appendItems = items => {
      for (const item of items) {
        const key = dedupeKey && item && typeof item[dedupeKey] === 'string' ? item[dedupeKey] : JSON.stringify(item)
        if (!key || seen.has(key)) continue
        seen.add(key)
        listItems.push(item)
      }
    }
    if (listSpec) appendItems(await this.extractListPage(session, listSpec))
    let pagesVisited = 1
    for (let pageNumber = 2; pageNumber <= maxPages; pageNumber += 1) {
      const clicked = await this.clickStep(session, { type: 'click', ...next })
      if (!clicked) break
      await sleep(waitMs)
      const beforeCount = listItems.length
      pagesVisited = pageNumber
      let fields = []
      if (fieldsSpec.length > 0) {
        try {
          const result = await session.cdp.send('Runtime.evaluate', {
            expression: buildRecipeExtractScript({ fields: fieldsSpec }),
            returnByValue: true,
            awaitPromise: true,
          })
          const value = result?.result?.value
          if (value && Array.isArray(value.fields)) fields = value.fields
        } catch {}
      }
      pageFields.push({ page: pageNumber, fields })
      if (listSpec) {
        appendItems(await this.extractListPage(session, listSpec))
        if (listItems.length === beforeCount) break
      }
    }
    return {
      pagesVisited,
      maxPages,
      pageFields,
      ...(listSpec ? { list: { itemSelector: listSpec.itemSelector, items: listItems } } : {}),
    }
  }

  async pageContains(session, text) {
    try {
      const expression = `(function () {
        function has(doc, depth) {
          if (!doc || depth > 4) return false;
          try {
            if ((doc.body && doc.body.innerText || '').indexOf(${JSON.stringify(text)}) >= 0) return true;
            var frames = doc.querySelectorAll('iframe');
            for (var i = 0; i < frames.length; i++) {
              try { if (frames[i].contentDocument && has(frames[i].contentDocument, depth + 1)) return true; } catch (e) {}
            }
          } catch (e) {}
          return false;
        }
        return has(document, 0);
      })()`
      const result = await session.cdp.send('Runtime.evaluate', { expression, returnByValue: true })
      return result?.result?.value === true
    } catch {
      return false
    }
  }

  imArchiveFile(storeId) {
    return path.join(this.imArchiveDir, `${sanitizeCredentialId(storeId)}.json`)
  }

  async loadImArchive(storeId) {
    if (this.imArchives.has(storeId)) return this.imArchives.get(storeId)
    let archive = { storeId, updatedAt: 0, messages: [] }
    try {
      const parsed = JSON.parse(await fsp.readFile(this.imArchiveFile(storeId), 'utf8'))
      if (parsed && Array.isArray(parsed.messages)) {
        archive = {
          storeId,
          updatedAt: Number(parsed.updatedAt) || 0,
          messages: parsed.messages.filter(item => item && typeof item.text === 'string' && item.text !== '').slice(-1000),
        }
      }
    } catch {}
    this.imArchives.set(storeId, archive)
    return archive
  }

  scheduleImArchivePersist(storeId) {
    const current = this.imArchiveTimers.get(storeId)
    if (current) clearTimeout(current)
    const timer = setTimeout(() => {
      this.imArchiveTimers.delete(storeId)
      this.persistImArchive(storeId).catch(error => log('persist im archive failed', error))
    }, 800)
    if (typeof timer.unref === 'function') timer.unref()
    this.imArchiveTimers.set(storeId, timer)
  }

  async persistImArchive(storeId) {
    const archive = await this.loadImArchive(storeId)
    await fsp.mkdir(this.imArchiveDir, { recursive: true })
    const file = this.imArchiveFile(storeId)
    const tmp = `${file}.tmp`
    await fsp.writeFile(tmp, JSON.stringify(archive, null, 2), { encoding: 'utf8', mode: 0o600 })
    await fsp.rename(tmp, file)
  }

  async persistImImages(storeId, urls) {
    const list = Array.isArray(urls) ? [...new Set(urls)].filter(url => typeof url === 'string' && /^https?:\/\//i.test(url)) : []
    if (list.length === 0) return []
    const storeKey = sanitizeCredentialId(storeId)
    const dir = path.join(this.imMediaDir, storeKey)
    const out = []
    for (const url of list.slice(0, 12)) {
      try {
        await fsp.mkdir(dir, { recursive: true })
        const mediaId = createHash('sha256').update(url).digest('hex').slice(0, 24)
        const existing = (await fsp.readdir(dir)).find(name => name.startsWith(`${mediaId}.`))
        if (existing) {
          const ext = existing.split('.').pop() || 'jpg'
          const contentType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg'
          out.push({
            mediaId,
            file: existing,
            path: `im-media/${storeKey}/${existing}`,
            url,
            contentType,
            bytes: (await fsp.stat(path.join(dir, existing))).size,
          })
          continue
        }
        const response = await fetch(url, {
          headers: {
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
            referer: 'https://shangoue.meituan.com/',
          },
          signal: AbortSignal.timeout(15000),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
        if (!contentType.startsWith('image/')) throw new Error(`not image: ${contentType || 'unknown'}`)
        const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : contentType.includes('gif') ? 'gif' : 'jpg'
        const file = `${mediaId}.${ext}`
        const absolute = path.join(dir, file)
        let bytes = 0
        try {
          bytes = (await fsp.stat(absolute)).size
        } catch {
          const buffer = Buffer.from(await response.arrayBuffer())
          if (buffer.length === 0) throw new Error('empty image')
          if (buffer.length > 15 * 1024 * 1024) throw new Error('image too large')
          await fsp.writeFile(absolute, buffer, { mode: 0o600 })
          bytes = buffer.length
        }
        out.push({
          mediaId,
          file,
          path: `im-media/${storeKey}/${file}`,
          url,
          contentType,
          bytes,
        })
      } catch (error) {
        out.push({ url, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return out
  }

  async appendImMessages(storeId, messages, source, meta = {}) {
    if (!Array.isArray(messages) || messages.length === 0) return
    const archive = await this.loadImArchive(storeId)
    const seen = new Set(archive.messages.map(item => `${item.direction}|${item.time}|${item.text}`))
    let changed = false
    for (const item of messages) {
      if (!item || typeof item.text !== 'string' || item.text === '') continue
      const direction = item.direction === 'merchant' ? 'merchant' : 'customer'
      const time = typeof item.time === 'string' ? item.time : ''
      const key = `${direction}|${time}|${item.text}`
      if (seen.has(key)) continue
      seen.add(key)
      const images = await this.persistImImages(storeId, item.images)
      archive.messages.push({
        at: now(),
        direction,
        text: item.text.slice(0, 1000),
        time,
        kind: typeof item.kind === 'string' ? item.kind : 'text',
        unread: item.unread === true,
        source,
        dialogId: meta.dialogId || 0,
        nickname: meta.nickname || '',
        images,
      })
      changed = true
    }
    if (!changed) return
    if (archive.messages.length > 1000) archive.messages.splice(0, archive.messages.length - 1000)
    archive.updatedAt = now()
    this.imArchives.set(storeId, archive)
    this.scheduleImArchivePersist(storeId)
  }

  async saveCollectionSnapshot(storeId, result) {
    try {
      await fsp.mkdir(this.collectionsDir, { recursive: true })
      await fsp.writeFile(path.join(this.collectionsDir, `${storeId}.json`), JSON.stringify(result, null, 2), 'utf8')
      const historyDir = path.join(this.collectionsDir, 'history', storeId)
      await fsp.mkdir(historyDir, { recursive: true })
      await fsp.writeFile(path.join(historyDir, `${result.at}.json`), JSON.stringify(result, null, 2), 'utf8')
      const entries = (await fsp.readdir(historyDir)).filter(name => name.endsWith('.json')).sort()
      const excess = entries.slice(0, Math.max(0, entries.length - 50))
      for (const name of excess) {
        try {
          await fsp.rm(path.join(historyDir, name), { force: true })
        } catch {}
      }
    } catch (error) {
      log('save collection snapshot failed', error)
    }
  }

  async readCollectionSnapshot(storeId) {
    try {
      return JSON.parse(await fsp.readFile(path.join(this.collectionsDir, `${storeId}.json`), 'utf8'))
    } catch {
      return null
    }
  }

  async readCollectionHistory(storeId, limit = 20) {
    try {
      const dir = path.join(this.collectionsDir, 'history', storeId)
      const names = (await fsp.readdir(dir))
        .filter(name => name.endsWith('.json'))
        .sort()
        .reverse()
        .slice(0, Math.max(1, Math.min(50, limit)))
      const out = []
      for (const name of names) {
        try {
          out.push(JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')))
        } catch {}
      }
      return out
    } catch {
      return []
    }
  }

  /** 比较两份采集结果，返回字段级变化。 */
  computeCollectionDiff(previous, next) {
    if (!previous || !next) return []
    const before = {}
    for (const page of previous.pages || []) {
      for (const field of page.fields || []) {
        before[`${page.id}|${field.key}`] = { pageId: page.id, pageName: page.name, ...field }
      }
    }
    const changes = []
    for (const page of next.pages || []) {
      for (const field of page.fields || []) {
        const key = `${page.id}|${field.key}`
        const prev = before[key]
        const from = prev ? prev.value : ''
        const to = field.value
        if (from !== to) {
          changes.push({
            pageId: page.id,
            pageName: page.name || page.id,
            key: field.key,
            label: field.label || field.key,
            from,
            to,
          })
        }
      }
    }
    return changes
  }

  async aggregateCollectionHistory(days = 7, options = {}) {
    const span = Math.max(1, Math.min(30, Number(days) || 7))
    const scope = options.scope === 'platform' || options.scope === 'physical' || options.scope === 'unbound' ? options.scope : 'all'
    const platform = typeof options.platform === 'string' ? options.platform : ''
    const physicalStoreId = typeof options.physicalStoreId === 'string' ? options.physicalStoreId : ''
    const scopedStores = this.stores.filter(store => {
      if (scope === 'platform') return platform !== '' && store.platform === platform
      if (scope === 'physical') return physicalStoreId !== '' && store.physicalStoreId === physicalStoreId
      if (scope === 'unbound') return !store.physicalStoreId
      return true
    })
    const today = new Date()
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (span - 1))
    const dayKeys = []
    for (let i = 0; i < span; i += 1) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
      dayKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
    }
    const keyOf = at => {
      const d = new Date(at)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }
    const selected = new Map()
    for (const store of scopedStores) {
      const history = await this.readCollectionHistory(store.id, 50)
      for (const snapshot of history) {
        const at = Number(snapshot?.at) || 0
        if (!at) continue
        const date = keyOf(at)
        if (!dayKeys.includes(date)) continue
        const key = `${store.id}|${date}`
        const prev = selected.get(key)
        if (!prev || at > prev.at) selected.set(key, { at, snapshot })
      }
    }
    const metric = (snapshot, keys) => {
      for (const key of keys) {
        for (const page of snapshot?.pages || []) {
          for (const field of page?.fields || []) {
            if (field?.key !== key) continue
            const value = Number(String(field.value == null ? '' : field.value).replace(/[^0-9.-]/g, ''))
            if (Number.isFinite(value)) return value
          }
        }
      }
      return 0
    }
    const result = []
    for (const date of dayKeys) {
      const byPlatform = {}
      let revenue = 0
      let orders = 0
      let collectedStores = 0
      for (const store of scopedStores) {
        const hit = selected.get(`${store.id}|${date}`)
        if (!hit) continue
        const storeRevenue = metric(hit.snapshot, ['settleIncome', 'revenue', 'revenueToday'])
        const storeOrders = metric(hit.snapshot, ['validOrders', 'orderCount', 'completedOrders'])
        revenue += storeRevenue
        orders += storeOrders
        collectedStores += 1
        const platform = store.platform || 'custom'
        if (!byPlatform[platform]) byPlatform[platform] = { revenue: 0, orders: 0, collectedStores: 0, stores: 0 }
        byPlatform[platform].revenue += storeRevenue
        byPlatform[platform].orders += storeOrders
        byPlatform[platform].collectedStores += 1
      }
      for (const store of scopedStores) {
        const platformKey = store.platform || 'custom'
        if (!byPlatform[platformKey]) byPlatform[platformKey] = { revenue: 0, orders: 0, collectedStores: 0, stores: 0 }
        byPlatform[platformKey].stores += 1
      }
      result.push({
        date,
        revenue: Math.round(revenue * 100) / 100,
        orders: Math.round(orders),
        collectedStores,
        totalStores: scopedStores.length,
        byPlatform,
      })
    }
    return {
      scope: { kind: scope, platform, physicalStoreId },
      days: result,
      today: result[result.length - 1] || null,
      yesterday: result[result.length - 2] || null,
    }
  }

  async searchStoreProductsByName(storeId, name) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，无法搜索商品')
    const store = session.store
    const poiId = String(store.platformStoreId || '').trim()
    if (!poiId || !name) return []
    const expression = `(async () => {
      const body = new URLSearchParams({ wmPoiId: ${JSON.stringify(poiId)}, needTag: '1', needCount: '1', needCombinationSpu: '2', brandId: '0', tagId: '0', searchWord: ${JSON.stringify(name)}, state: '0', saleStatus: '0', limitSale: '0', noStockAutoClear: '-1', stockState: '0', minMonthSale: '-1', maxMonthSale: '-1', sellState: '0', minPrice: '-1', maxPrice: '-1', productProblem: '0', tabStatus: '0', sortType: '0', pageSize: '50', pageNum: '1', productProblems: '' });
      const res = await fetch('/reuse/sc/product/retail/r/searchListPageNew', { method:'POST', credentials:'include', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body: body.toString() });
      const json = await res.json();
      return (json?.data?.productList || []).map((product) => ({ id: Number(product.id) || 0, name: product.name || '', skuIds: (product.wmProductSkus || []).map((sku) => Number(sku.id) || 0).filter(Boolean) }));
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
    const value = result?.result?.value
    return Array.isArray(value) ? value : []
  }

  async syncStoreProducts(storeId) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const store = session.store
    const poiId = String(store.platformStoreId || '').trim()
    if (!poiId) throw new UserError('店铺缺少平台门店 ID，无法同步商品')
    const expression = `(async () => {
      const poi = ${JSON.stringify(poiId)};
      const out = [];
      let total = 0;
      let page = 1;
      while (page <= 30) {
        const body = new URLSearchParams({
          wmPoiId: poi, needTag: '1', needCount: '1', needCombinationSpu: '2', brandId: '0', tagId: '0',
          searchWord: '', state: '0', saleStatus: '0', limitSale: '0', noStockAutoClear: '-1', stockState: '0',
          minMonthSale: '-1', maxMonthSale: '-1', sellState: '0', minPrice: '-1', maxPrice: '-1', productProblem: '0',
          tabStatus: '0', sortType: '0', pageSize: '50', pageNum: String(page), productProblems: ''
        });
        const response = await fetch('/reuse/sc/product/retail/r/searchListPageNew', {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString()
        });
        const json = await response.json();
        if (json.code !== 0) throw new Error(json.msg || ('HTTP ' + response.status));
        const list = json.data && Array.isArray(json.data.productList) ? json.data.productList : [];
        total = Number(json.data && json.data.totalCount) || total;
        for (const product of list) {
          const sku = Array.isArray(product.wmProductSkus) && product.wmProductSkus[0] ? product.wmProductSkus[0] : {};
          out.push({
            id: product.id,
            name: product.name || '',
            price: Number(sku.price) || 0,
            stock: Number(sku.stock) || 0,
            sellStatus: Number(product.sellStatus) || 0,
            category: product.categoryName || '',
            picture: product.picture || '',
            spuCode: product.appSpuCode || '',
            upcCode: product.upcCode || sku.upcCode || '',
            skuId: sku.id || product.skuId || 0,
            skus: (Array.isArray(product.wmProductSkus) ? product.wmProductSkus : []).map(item => ({
              id: item.id || 0,
              spec: item.spec || '',
              price: Number(item.price) || 0,
              stock: Number(item.stock) || 0,
              upcCode: item.upcCode || '',
              sourceFoodCode: item.sourceFoodCode || '',
              sellStatus: Number(item.sellStatus) || 0,
            })),
          });
        }
        if (list.length === 0 || out.length >= total) break;
        page += 1;
      }
      return { total, products: out };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 })
    const value = result && result.result ? result.result.value : null
    if (!value || !Array.isArray(value.products)) throw new UserError('商品列表接口未返回有效数据')
    const payload = {
      storeId: store.id,
      storeName: store.name,
      platform: store.platform,
      platformStoreId: poiId,
      at: now(),
      total: Number(value.total) || value.products.length,
      products: value.products,
    }
    await fsp.mkdir(this.productDir, { recursive: true })
    try {
      this.platformStore.capture({
        platform: store.platform || 'meituan',
        storeId: store.id,
        source: 'product.searchListPageNew',
        endpoint: '/reuse/sc/product/retail/r/searchListPageNew',
        entities: payload.products.map((product, index) => ({
          entityType: 'product_list_item',
          platformId: String(product.id || product.spuId || product.productId || index),
          raw: product,
        })),
      })
    } catch (error) { log('platform product list capture failed', error) }
    await fsp.writeFile(path.join(this.productDir, `${sanitizeCredentialId(store.id)}.json`), JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
    this.productStore.upsertSnapshot(payload)
    await this.recordProductSnapshotHistory(payload)
    return { storeId: store.id, total: payload.total, count: payload.products.length }
  }

  async loadProductSnapshotHistory() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productSnapshotHistoryFile, 'utf8'))
      return raw && typeof raw === 'object' && raw.stores ? raw : { version: 1, stores: {} }
    } catch {
      return { version: 1, stores: {} }
    }
  }

  async recordProductSnapshotHistory(payload) {
    const history = await this.loadProductSnapshotHistory()
    const rows = this.flattenProductSnapshot(payload).map(row => ({ skuId: row.skuId, spuId: row.spuId, skuCode: row.skuCode, name: row.name, spec: row.spec, price: row.price, stock: row.stock, sellStatus: row.sellStatus }))
    const entry = { at: Number(payload.at) || now(), total: Number(payload.total) || rows.length, rows }
    const store = history.stores[payload.storeId] || { snapshots: [] }
    store.snapshots = [entry, ...(store.snapshots || [])].slice(0, 20)
    store.updatedAt = now()
    history.stores[payload.storeId] = store
    await fsp.writeFile(this.productSnapshotHistoryFile, JSON.stringify(history, null, 2), { encoding: 'utf8', mode: 0o600 })
    return entry
  }

  async productSnapshotHistory(storeId, skuId = 0) {
    const history = await this.loadProductSnapshotHistory()
    const store = history.stores[storeId]
    if (!store) return []
    return (store.snapshots || []).map(snapshot => {
      const row = Number(skuId) > 0 ? (snapshot.rows || []).find(item => Number(item.skuId) === Number(skuId)) : null
      return { at: snapshot.at, total: snapshot.total, sku: row || null }
    })
  }

  async compareProductSnapshots(storeId, skuId, fromAt, toAt) {
    const list = await this.productSnapshotHistory(storeId, skuId)
    const withSku = list.filter(item => item.sku)
    if (withSku.length === 0) return { storeId, skuId, from: null, to: null, delta: null }
    const from = fromAt ? withSku.find(item => item.at <= Number(fromAt)) || withSku[withSku.length - 1] : withSku[withSku.length - 1]
    const to = toAt ? withSku.find(item => item.at <= Number(toAt)) || withSku[0] : withSku[0]
    return {
      storeId, skuId, from, to,
      delta: {
        price: Number(to.sku.price) - Number(from.sku.price),
        stock: Number(to.sku.stock) - Number(from.sku.stock),
        sellStatus: Number(to.sku.sellStatus) - Number(from.sku.sellStatus),
      },
    }
  }

  async capabilityStatus() {
    let certs = { version: 1, certifications: [] }
    try { certs = JSON.parse(await fsp.readFile(this.capabilityCertFile, 'utf8')) } catch {}
    const certifications = Array.isArray(certs.certifications) ? certs.certifications : []
    const active = certifications.filter(item => item.status === 'certified' && (!item.expiresAt || item.expiresAt > now()))
    const levels = active.map(item => Number(item.level) || 0)
    return { certifications, active, headline: levels.length ? Math.max(...levels) : 0, minimumLevel: levels.length ? Math.min(...levels) : 0, killSwitch: await this.killSwitchState(), alerts: await this.listAlerts(20), audit: await this.dailyAudit() }
  }

  async capabilityPassport() {
    const status = await this.capabilityStatus()
    const latest = new Map()
    for (const cert of status.certifications || []) {
      const key = cert.action
      if (!latest.has(key) || (cert.testedAt || 0) > (latest.get(key).testedAt || 0)) latest.set(key, cert)
    }
    const vectors = {
      price: { A: 7, S: 3, T: 4, R: 5, V: 4, C: 4, G: 4, O: 4, D: 3, B: 4, P: 3, M: 3 },
      stock: { A: 7, S: 3, T: 4, R: 5, V: 4, C: 4, G: 4, O: 4, D: 3, B: 4, P: 3, M: 3 },
      shelf: { A: 7, S: 3, T: 4, R: 5, V: 4, C: 4, G: 4, O: 4, D: 3, B: 4, P: 3, M: 3 },
      'tag.add': { A: 5, S: 3, T: 3, R: 4, V: 4, C: 3, G: 3, O: 3, D: 2, B: 3, P: 2, M: 3 },
      'tag.remove': { A: 5, S: 3, T: 3, R: 4, V: 4, C: 3, G: 3, O: 3, D: 2, B: 3, P: 2, M: 3 },
      'attr.set': { A: 5, S: 3, T: 3, R: 4, V: 4, C: 3, G: 3, O: 3, D: 2, B: 3, P: 2, M: 2 },
      'category.set': { A: 5, S: 3, T: 3, R: 4, V: 4, C: 4, G: 3, O: 3, D: 2, B: 3, P: 2, M: 2 },
      'category.migrate': { A: 5, S: 3, T: 3, R: 4, V: 4, C: 4, G: 4, O: 4, D: 2, B: 3, P: 2, M: 2 },
      'title.set': { A: 4, S: 3, T: 2, R: 3, V: 4, C: 2, G: 2, O: 2, D: 1, B: 2, P: 1, M: 1 },
      'detail.set': { A: 4, S: 3, T: 2, R: 3, V: 4, C: 2, G: 2, O: 2, D: 1, B: 2, P: 1, M: 1 },
      'image.set': { A: 4, S: 3, T: 2, R: 3, V: 4, C: 2, G: 2, O: 2, D: 1, B: 2, P: 1, M: 1 },
    }
    const impacts = { price: 'I2', stock: 'I2', shelf: 'I2', 'tag.add': 'I3', 'tag.remove': 'I3', 'attr.set': 'I3', 'category.set': 'I3', 'category.migrate': 'I3', 'title.set': 'I3', 'detail.set': 'I3', 'image.set': 'I3' }
    const rows = []
    for (const [action, cert] of latest.entries()) {
      const vector = vectors[action] || { A: cert.level || 0, S: 1, T: 1, R: 1, V: 1, C: 0, G: 1, O: 1, D: 1, B: 2, P: 1, M: 1 }
      const expired = cert?.expiresAt && cert.expiresAt <= now()
      rows.push(this.buildPassportRow(action, vector, impacts[action] || 'I3', expired ? 'expired' : (cert.status || 'certified'), cert))
    }
    const previews = [
      { action: 'discount.aggregate', impact: 'I0', status: 'preview', vector: { A: 7, S: 2, T: 3, R: 4, V: 3, C: null, G: 2, O: 4, D: 4, B: 4, P: 2, M: 3 } },
      { action: 'promotion.budget.read', impact: 'I0', status: 'preview', vector: { A: 7, S: 2, T: 3, R: 4, V: 4, C: null, G: 2, O: 4, D: 4, B: 4, P: 2, M: 2 } },
      { action: 'promotion.budget.adjust', impact: 'I4', status: 'preview', vector: { A: 4, S: 2, T: 3, R: 4, V: 4, C: 3, G: 4, O: 4, D: 4, B: 4, P: 3, M: 2 } },
      { action: 'product.create', impact: 'I5', status: 'experimental', vector: { A: 1, S: 1, T: 1, R: 1, V: 1, C: 0, G: 2, O: 1, D: 1, B: 3, P: 1, M: 1 } },
      { action: 'product.delete', impact: 'I5', status: 'experimental', vector: { A: 1, S: 1, T: 1, R: 2, V: 1, C: 2, G: 2, O: 1, D: 1, B: 3, P: 1, M: 1 } },
      { action: 'activity.create', impact: 'I4', status: 'experimental', vector: { A: 1, S: 1, T: 1, R: 1, V: 1, C: 0, G: 2, O: 1, D: 1, B: 3, P: 1, M: 1 } },
    ]
    for (const item of previews) {
      if (!rows.some(row => row.action === item.action)) rows.push(this.buildPassportRow(item.action, item.vector, item.impact, item.status, null))
    }
    rows.sort((a, b) => a.impact.localeCompare(b.impact) || String(a.action).localeCompare(String(b.action)))
    return {
      generatedAt: now(),
      dimensions: [
        { key: 'A', name: '自动化', question: '谁在执行' },
        { key: 'S', name: '作用域', question: '影响多大范围' },
        { key: 'T', name: '时效性', question: '多快' },
        { key: 'R', name: '可靠性', question: '成功率与失败隔离' },
        { key: 'V', name: '可验证性', question: '写完能否证明' },
        { key: 'C', name: '可恢复性', question: '错了能否恢复' },
        { key: 'G', name: '安全护栏', question: '爆炸半径限制' },
        { key: 'O', name: '可观测性', question: '能否看见' },
        { key: 'D', name: '数据上下文', question: '数据是否新鲜' },
        { key: 'B', name: '业务价值', question: '值不值得' },
        { key: 'P', name: '合规审计', question: '能否追责' },
        { key: 'M', name: '可维护性', question: '平台改版后能否活' },
      ],
      capabilities: rows,
      summary: { total: rows.length, certified: rows.filter(row => row.status === 'certified').length, preview: rows.filter(row => row.status === 'preview').length, experimental: rows.filter(row => row.status === 'experimental').length, headline: status.headline, minimumLevel: status.minimumLevel },
    }
  }

  buildPassportRow(action, vector, impact, status, cert) {
    const average = keys => {
      const values = keys.map(key => vector[key]).filter(value => typeof value === 'number')
      return values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : null
    }
    const trust = average(['R', 'V', 'C', 'G', 'O', 'P'])
    const execution = average(['A', 'S', 'T'])
    const value = average(['B', 'D', 'M'])
    const gates = {
      write: vector.C !== null && vector.V >= 2 && vector.G >= 2 && vector.A >= 1,
      multiStore: vector.S >= 3 && vector.R >= 4 && vector.V >= 4,
      unattended: vector.A >= 6 && vector.R >= 4 && vector.V >= 4 && vector.C >= 4 && vector.G >= 4 && vector.O >= 3,
      financial: impact === 'I4' ? (vector.A <= 4 && vector.G >= 4 && vector.V >= 3 && vector.P >= 2) : null,
      destructive: impact === 'I5' ? (vector.C >= 3 && vector.G >= 3 && vector.P >= 2 && vector.A <= 3) : null,
    }
    return {
      action, impact, status,
      vector, trustIndex: trust, executionIndex: execution, valueIndex: value,
      grants: {
        read: true, preview: true,
        write: status !== 'experimental' && gates.write,
        recover: typeof vector.C === 'number' && vector.C >= 3,
        schedule: vector.A >= 6,
        predict: vector.D >= 3,
      },
      gates,
      certifiedAt: cert?.testedAt || null,
      expiresAt: cert?.expiresAt || null,
      evidence: cert?.evidence || [],
      notes: cert?.notes || '',
    }
  }

  async assertCapability(action, options = {}) {
    const passport = await this.capabilityPassport()
    const row = passport.capabilities.find(item => item.action === action)
    if (!row) throw new UserError('能力护照中没有该动作：' + action)
    const issues = []
    const storeIds = Array.isArray(options.storeIds) ? [...new Set(options.storeIds.filter(Boolean))] : []
    const mode = String(options.mode || 'write')
    if ((mode === 'write' || mode === 'financial' || mode === 'destructive') && (!row.grants.write || !row.gates.write)) issues.push('写入闸门未通过')
    if (storeIds.length > 1 && !row.gates.multiStore) issues.push('多店闸门未通过')
    if (mode === 'unattended' && !row.gates.unattended) issues.push('无人值守闸门未通过')
    if (mode === 'financial' && row.gates.financial === false) issues.push('财务动作闸门未通过')
    if (mode === 'destructive' && row.gates.destructive === false) issues.push('破坏性动作闸门未通过')
    if (row.status === 'expired') issues.push('认证已过期')
    if (row.status === 'experimental') issues.push('能力仍在实验阶段')
    if (issues.length) throw new UserError('能力护照拦截：' + action + '：' + issues.join('；'))
    return row
  }

  capabilityGateRules() {
    return [
      { id: 'kind.capability', label: '不是一次性任务，是可复用能力', required: true },
      { id: 'api', label: '有后端 API', required: true },
      { id: 'tool', label: '有 Agent 工具', required: true },
      { id: 'ui', label: '有工作台 UI', required: true },
      { id: 'audit', label: '有审计/台账', required: true },
      { id: 'tests', label: '有回归测试', required: true },
      { id: 'docs', label: '有文档', required: true },
      { id: 'write.job', label: '写操作必须走异步 job', required: 'when-write' },
      { id: 'readback', label: '写后可读回', required: 'when-write' },
      { id: 'idempotent', label: '写操作幂等', required: 'when-write' },
    ]
  }

  async loadCapabilityGate() {
    try { const raw = JSON.parse(await fsp.readFile(this.capabilityGateFile, 'utf8')); return { version: 1, checks: Array.isArray(raw?.checks) ? raw.checks : [] } } catch { return { version: 1, checks: [] } }
  }

  controlStandards() {
    return {
      positive: [
        { id: 'preview', name: '写前必须预览', when: 'write' },
        { id: 'audit', name: '操作必须留审计', when: 'always' },
        { id: 'readback', name: '写后必须读回', when: 'write' },
        { id: 'idempotent', name: '写操作必须幂等', when: 'write' },
        { id: 'job', name: '写操作必须走异步 job', when: 'write' },
        { id: 'tests', name: '必须有回归测试', when: 'always' },
        { id: 'docs', name: '必须有文档', when: 'always' },
        { id: 'observability', name: '必须有状态/失败证据', when: 'always' },
        { id: 'rbac', name: '必须有角色/门店权限', when: 'production' },
      ],
      negative: [
        { id: 'directWrite', name: '禁止绕过 job 直接写平台' },
        { id: 'crossTenant', name: '禁止跨租户/跨门店越权' },
        { id: 'secretLeak', name: '禁止把密钥/密码写进日志' },
        { id: 'unconfirmedDestructive', name: '禁止未确认的删除/发布/下线' },
        { id: 'silentFailure', name: '禁止失败后仍报成功' },
        { id: 'duplicateWrite', name: '禁止重复写入' },
        { id: 'killSwitchBypass', name: '禁止绕过 kill switch' },
      ],
    }
  }

  async runControlGate(input = {}) {
    const standard = this.controlStandards()
    const write = input.write === true
    const production = input.production === true
    const controls = input.controls && typeof input.controls === 'object' ? input.controls : {}
    const checks = []
    for (const item of standard.positive) {
      if (item.when === 'write' && !write) continue
      if (item.when === 'production' && !production) continue
      checks.push({ kind: 'positive', id: item.id, name: item.name, pass: controls[item.id] === true })
    }
    for (const item of standard.negative) {
      checks.push({ kind: 'negative', id: item.id, name: item.name, pass: controls[item.id] !== true })
    }
    const failed = checks.filter(check => !check.pass)
    const gate = { id: 'ctrl-' + now() + '-' + Math.random().toString(36).slice(2, 6), name: String(input.name || '未命名能力'), write, production, verdict: failed.length ? 'fail' : 'pass', checks, failed: failed.map(check => check.id), at: now() }
    const state = await this.loadCapabilityGate()
    state.checks.unshift(gate)
    await fsp.writeFile(this.capabilityGateFile, JSON.stringify({ version: 1, checks: state.checks.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return gate
  }

  async runCapabilityGate(input = {}) {
    const name = String(input.name || '').trim()
    if (!name) throw new UserError('能力名称必填')
    const kind = input.kind === 'one-off' ? 'one-off' : 'capability'
    const write = input.write === true
    const checks = []
    const add = (id, label, pass, detail) => checks.push({ id, label, pass: pass === true, required: true, detail: String(detail || '') })
    add('kind.capability', '不是一次性任务，是可复用能力', kind === 'capability', kind === 'one-off' ? '一次性任务不能认证为能力' : '')
    add('api', '有后端 API', Array.isArray(input.api) ? input.api.length > 0 : String(input.api || '').trim() !== '', input.api)
    add('tool', '有 Agent 工具', Array.isArray(input.tools) ? input.tools.length > 0 : String(input.tools || '').trim() !== '', input.tools)
    add('ui', '有工作台 UI', input.ui !== undefined && input.ui !== false && input.ui !== '', input.ui)
    add('audit', '有审计/台账', input.audit === true, input.audit)
    add('tests', '有回归测试', Array.isArray(input.tests) ? input.tests.length > 0 : String(input.tests || '').trim() !== '', input.tests)
    add('docs', '有文档', Array.isArray(input.docs) ? input.docs.length > 0 : String(input.docs || '').trim() !== '', input.docs)
    if (write) {
      add('write.job', '写操作必须走异步 job', input.jobOnly === true, input.jobOnly)
      add('readback', '写后可读回', input.readback === true, input.readback)
      add('idempotent', '写操作幂等', input.idempotent === true, input.idempotent)
    }
    const failed = checks.filter(check => !check.pass)
    const gate = { id: 'gate-' + now() + '-' + Math.random().toString(36).slice(2, 6), name, kind, write, verdict: failed.length === 0 ? 'pass' : 'fail', checks, failed: failed.map(check => check.id), evidence: Array.isArray(input.evidence) ? input.evidence : [], at: now() }
    const state = await this.loadCapabilityGate()
    state.checks.unshift(gate)
    await fsp.writeFile(this.capabilityGateFile, JSON.stringify({ version: 1, checks: state.checks.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return gate
  }

  async capabilityGateState() {
    const state = await this.loadCapabilityGate()
    return { rules: this.capabilityGateRules(), checks: state.checks.slice(0, 20) }
  }

  async certifyCapability(input = {}) {
    if (input.confirm !== true) throw new UserError('认证必须显式 confirm=true')
    const level = Math.max(0, Math.min(7, Number(input.level) || 0))
    const platform = String(input.platform || 'meituan')
    const action = String(input.action || 'all')
    const certs = await this.capabilityStatus().then(status => ({ version: 1, certifications: status.certifications })).catch(() => ({ version: 1, certifications: [] }))
    const cert = {
      id: 'cert-' + now() + '-' + Math.random().toString(36).slice(2, 6),
      deviceId: String(input.deviceId || 'local'),
      platform, action, level,
      status: level > 0 ? 'certified' : 'revoked',
      suiteVersion: String(input.suiteVersion || 'L0-L7-v1'),
      testedAt: now(),
      expiresAt: now() + 30 * 86400000,
      evidence: Array.isArray(input.evidence) ? input.evidence : [],
      notes: String(input.notes || ''),
    }
    certs.certifications = [cert, ...(certs.certifications || []).filter(item => !(item.platform === platform && item.action === action))].slice(0, 100)
    await fsp.writeFile(this.capabilityCertFile, JSON.stringify(certs, null, 2), { encoding: 'utf8', mode: 0o600 })
    return cert
  }

  async killSwitchState() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.killSwitchFile, 'utf8'))
      return { active: raw?.active === true, reason: String(raw?.reason || ''), updatedAt: Number(raw?.updatedAt) || 0 }
    } catch {
      return { active: false, reason: '', updatedAt: 0 }
    }
  }

  async setKillSwitch(input = {}) {
    const state = { active: input.active === true, reason: String(input.reason || ''), updatedAt: now() }
    await fsp.writeFile(this.killSwitchFile, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 })
    return state
  }

  isTestStore(storeId) {
    return this.testStoreIds.has(String(storeId || ''))
  }

  assertTestStore(storeId) {
    if (!this.isTestStore(storeId)) throw new UserError('该门店不在测试白名单，请在数据目录的 test-store-policy.json 中配置测试门店')
    return true
  }

  testStorePolicy() {
    return { testStoreIds: [...this.testStoreIds], confirmBypass: true, otherStoresBlocked: true }
  }

  async assertConfirmForApproval(id, input, message) {
    if (input?.confirm === true) return true
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批不存在')
    if (this.isTestStore(approval.storeId)) return true
    throw new UserError(message)
  }

  async assertWritesAllowed() {
    const state = await this.killSwitchState()
    if (state.active) throw new UserError('Kill switch 已开启，所有写入被禁止' + (state.reason ? '：' + state.reason : ''))
    return state
  }

  async raiseAlert(input = {}) {
    const alerts = await this.listAlerts(200)
    const alert = { id: 'alert-' + now() + '-' + Math.random().toString(36).slice(2, 6), at: now(), level: String(input.level || 'warning'), code: String(input.code || 'GENERAL'), message: String(input.message || ''), suggestion: String(input.suggestion || ''), action: input.action || null, context: input.context || null, acknowledged: false }
    alerts.unshift(alert)
    await fsp.writeFile(this.alertFile, JSON.stringify({ version: 1, alerts: alerts.slice(0, 200) }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return alert
  }

  async listAlerts(limit = 20) {
    try {
      const raw = JSON.parse(await fsp.readFile(this.alertFile, 'utf8'))
      return (Array.isArray(raw?.alerts) ? raw.alerts : []).slice(0, limit)
    } catch {
      return []
    }
  }

  async acknowledgeAllAlerts(input = {}) {
    const alerts = await this.listAlerts(200)
    const code = String(input.code || '')
    const level = String(input.level || '')
    let count = 0
    for (const alert of alerts) {
      if (alert.acknowledged) continue
      if (code && alert.code !== code) continue
      if (level && alert.level !== level) continue
      alert.acknowledged = true
      alert.acknowledgedAt = now()
      count += 1
    }
    await fsp.writeFile(this.alertFile, JSON.stringify({ version: 1, alerts }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { acknowledged: count, remaining: alerts.filter(alert => !alert.acknowledged).length }
  }

  async acknowledgeAlert(id) {
    const alerts = await this.listAlerts(200)
    const alert = alerts.find(item => item.id === id)
    if (!alert) throw new UserError('告警不存在')
    alert.acknowledged = true
    alert.acknowledgedAt = now()
    await fsp.writeFile(this.alertFile, JSON.stringify({ version: 1, alerts }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return alert
  }

  async previewPromotionAlert(id) {
    const alert = (await this.listAlerts(200)).find(item => item.id === id)
    if (!alert) throw new UserError('告警不存在')
    const action = alert.action
    if (!action || action.kind !== 'promotion.budget.adjust') throw new UserError('该告警没有可执行的预算调整')
    const preview = await this.adjustPromotionBudget({ storeId: action.storeId, mode: action.mode, amount: action.amount, confirm: false })
    return { alert, preview, requiresSupervisorApproval: true }
  }

  async approvePromotionAlert(id, input = {}) {
    if (input.confirm !== true) throw new UserError('主管审批必须显式 confirm=true')
    const approvedBy = String(input.approvedBy || '').trim()
    if (approvedBy === '') throw new UserError('必须记录主管审批人 approvedBy')
    const alert = (await this.listAlerts(200)).find(item => item.id === id)
    if (!alert) throw new UserError('告警不存在')
    if (alert.acknowledged) throw new UserError('告警已关闭，无需重复处理')
    const action = alert.action
    if (!action || action.kind !== 'promotion.budget.adjust') throw new UserError('该告警没有可执行的预算调整')
    const preview = await this.adjustPromotionBudget({ storeId: action.storeId, mode: action.mode, amount: action.amount, confirm: false })
    if (preview.alreadyApplied === true) {
      await this.acknowledgeAlert(alert.id)
      return { alert, preview, alreadyApplied: true, approvedBy }
    }
    const job = await this.createPromotionJob({ storeId: action.storeId, mode: action.mode, amount: action.amount, expectedBefore: preview.current.dailyBudget, confirm: true, operationId: 'promo-alert-' + alert.id, alertId: alert.id })
    return { alert, preview, job, approvedBy }
  }

  async createDataBackup(input = {}) {
    if (input.confirm !== true) throw new UserError('创建备份必须显式 confirm=true')
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-')
    const dir = path.join(this.dataDir, 'backups', 'backup-' + stamp)
    await fsp.mkdir(dir, { recursive: true })
    const entries = await fsp.readdir(this.dataDir, { withFileTypes: true })
    const copied = []
    const skipped = []
    let bytes = 0
    const maxFileBytes = 100 * 1024 * 1024
    const maxTotalBytes = 500 * 1024 * 1024
    for (const entry of entries) {
      if (entry.isFile() !== true) continue
      if (!/\.(json|db)$/i.test(entry.name)) continue
      if (/\.tmp$/i.test(entry.name)) continue
      const source = path.join(this.dataDir, entry.name)
      const stat = await fsp.stat(source)
      if (stat.size > maxFileBytes || bytes + stat.size > maxTotalBytes) {
        skipped.push({ name: entry.name, bytes: stat.size, reason: stat.size > maxFileBytes ? 'file-too-large' : 'total-limit' })
        continue
      }
      const target = path.join(dir, entry.name)
      await fsp.copyFile(source, target)
      bytes += stat.size
      copied.push({ name: entry.name, bytes: stat.size })
    }
    return { ok: true, directory: dir, files: copied.length, bytes, copied, skipped }
  }

  async listDataBackups() {
    const root = path.join(this.dataDir, 'backups')
    try {
      const entries = await fsp.readdir(root, { withFileTypes: true })
      const backups = []
      for (const entry of entries) {
        if (entry.isDirectory() !== true) continue
        const dir = path.join(root, entry.name)
        const files = await fsp.readdir(dir)
        let bytes = 0
        for (const file of files) {
          try { bytes += (await fsp.stat(path.join(dir, file))).size } catch (_) {}
        }
        backups.push({ name: entry.name, files: files.length, bytes })
      }
      return { backups: backups.sort((a, b) => b.name.localeCompare(a.name)).slice(0, 30) }
    } catch { return { backups: [] } }
  }

  async verifyDataBackup(input = {}) {
    const root = path.join(this.dataDir, 'backups')
    let name = String(input.name || '').trim()
    if (name === '') {
      const listed = await this.listDataBackups()
      name = listed.backups[0]?.name || ''
    }
    if (!/^backup-[0-9TZ.\-]+$/.test(name)) throw new UserError('备份名称不合法')
    const dir = path.join(root, name)
    const resolved = path.resolve(dir)
    if (resolved.startsWith(path.resolve(root) + path.sep) === false) throw new UserError('备份路径越界')
    const files = await fsp.readdir(dir)
    const checked = []
    for (const file of files) {
      if (!/\.json$/i.test(file)) continue
      try {
        JSON.parse((await fsp.readFile(path.join(dir, file), 'utf8')).replace(/^\uFEFF/, ''))
        checked.push({ name: file, ok: true })
      } catch (error) {
        checked.push({ name: file, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { ok: checked.every(item => item.ok), name, jsonFiles: checked.length, failed: checked.filter(item => item.ok !== true).length, checked }
  }

  async observabilitySummary() {
    const queues = [
      { name: 'change-set', jobs: await this.loadChangeSetJobs() },
      { name: 'product-batch', jobs: await this.loadProductBatchJobs() },
      { name: 'content-batch', jobs: await this.loadContentBatchJobs() },
      { name: 'promotion-budget', jobs: await this.loadPromotionJobs() },
      { name: 'sync-reconcile', jobs: [...this.syncJobs.values()] },
    ].map(queue => {
      const counts = {}
      for (const job of queue.jobs) counts[job.status || 'unknown'] = (counts[job.status || 'unknown'] || 0) + 1
      const success = (counts.succeeded || 0) + (counts.verified || 0) + (counts.done || 0)
      const failed = (counts.failed || 0) + (counts.partial || 0) + (counts.interrupted || 0)
      const active = (counts.queued || 0) + (counts.running || 0) + (counts.verifying || 0)
      const lastFailure = queue.jobs.filter(job => ['failed', 'partial', 'interrupted'].includes(job.status)).sort((a, b) => Number(b.finishedAt || b.updatedAt || 0) - Number(a.finishedAt || a.updatedAt || 0))[0] || null
      const errorCounts = new Map()
      for (const job of queue.jobs) {
        const errors = []
        if (job.error) errors.push(String(job.error))
        if (job.result?.error) errors.push(String(job.result.error))
        for (const item of job.items || []) if (item.error) errors.push(String(item.error))
        for (const error of errors) {
          const key = error.slice(0, 160)
          errorCounts.set(key, (errorCounts.get(key) || 0) + 1)
        }
      }
      const topErrors = [...errorCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([error, count]) => ({ error, count }))
      return { name: queue.name, total: queue.jobs.length, counts, success, failed, active, successRate: success + failed > 0 ? Math.round(success / (success + failed) * 1000) / 10 : null, lastFailure: lastFailure ? { id: lastFailure.id, status: lastFailure.status, error: String(lastFailure.error || ''), at: Number(lastFailure.finishedAt || lastFailure.updatedAt || 0) } : null, topErrors }
    })
    const matrix = this.capabilities.matrix()
    return {
      generatedAt: now(),
      queues,
      totals: {
        jobs: queues.reduce((sum, queue) => sum + queue.total, 0),
        active: queues.reduce((sum, queue) => sum + queue.active, 0),
        failed: queues.reduce((sum, queue) => sum + queue.failed, 0),
        alertsOpen: (await this.listAlerts(200)).filter(alert => alert.acknowledged !== true).length,
      },
      capability: matrix.platforms.map(platform => ({ platform: platform.platform, counts: platform.counts })),
    }
  }

  async dailyAudit() {
    const approvals = await this.loadProductApprovals()
    const today = new Date().toISOString().slice(0, 10)
    const todays = approvals.filter(item => new Date(item.createdAt || item.at || 0).toISOString().slice(0, 10) === today)
    return {
      date: today,
      approvals: todays.length,
      verified: todays.filter(item => item.status === 'approved' || item.status === 'restored').length,
      rolledBack: todays.filter(item => item.status === 'rolled_back').length,
      failed: todays.filter(item => item.status === 'failed' || item.status === 'rollback_failed').length,
      alerts: (await this.listAlerts(200)).filter(item => new Date(item.at).toISOString().slice(0, 10) === today).length,
      killSwitch: await this.killSwitchState(),
    }
  }


  recordUxEvents(session = {}, events = []) {
    return this.uxTelemetry.append(session, events)
  }

  uxTelemetrySummary(query = {}) {
    return this.uxTelemetry.summary(query)
  }

  uxTelemetryHeatmap(query = {}) {
    return this.uxTelemetry.heatmap(query)
  }

  uxTelemetryEvents(query = {}) {
    return this.uxTelemetry.events(query)
  }

  productDbStatus() {
    return { ...this.productStore.status(), actions: this.productStore.actionCatalog() }
  }

  productDbSync() {
    const result = this.productStore.syncFromDir(this.productDir, file => JSON.parse(fs.readFileSync(file, 'utf8')))
    return { ...result, ...this.productDbStatus() }
  }

  async productIssues(input = {}) {
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 20))
    const storeIds = Array.isArray(input.storeIds) && input.storeIds.length > 0
      ? input.storeIds.map(String).filter(Boolean)
      : ['mw-11', 'mw-21']
    const master = await this.productMaster({ limit: 800 })
    const seen = new Set()
    const targets = []
    for (const group of master.groups || []) {
      for (const variant of group.variants || []) {
        if (!storeIds.includes(variant.storeId) || seen.has(variant.storeId + ':' + variant.spuId)) continue
        seen.add(variant.storeId + ':' + variant.spuId)
        targets.push({ group, variant })
        if (targets.length >= limit) break
      }
      if (targets.length >= limit) break
    }
    const items = []
    for (const target of targets) {
      const { group, variant } = target
      const issues = []
      const add = (type, severity, title, evidence, skuId = 0) => {
        issues.push({ id: 'issue-' + variant.storeId + '-' + variant.spuId + '-' + type + '-' + (skuId || 0), type, severity, title, evidence, skuId: Number(skuId) || 0 })
      }
      try {
        const detail = await this.readProductDetail(variant.storeId, variant.spuId)
        const vo = detail?.data?.uniProductVo || {}
        const name = String(vo.name || group.name || '')
        if (!String(vo.basePic?.[0]?.productPicInfo?.picUrl || '').trim()) add('missing_image', 'critical', '缺少主图', 'basePic 为空')
        if (!String(vo.productTextDesc || '').trim()) add('missing_detail', 'warning', '缺少文字详情', 'productTextDesc 为空')
        if (!String(vo.sellingPoint || '').trim()) add('missing_selling_point', 'info', '缺少商品卖点', 'sellingPoint 为空')
        if (!Array.isArray(vo.tagList) || vo.tagList.length === 0) add('missing_store_category', 'warning', '缺少店内分类', 'tagList 为空')
        if (name.trim().length < 8) add('title_too_short', 'warning', '标题过短', '当前长度 ' + name.trim().length)
        if (name.trim().length > 45) add('title_too_long', 'warning', '标题过长', '当前长度 ' + name.trim().length)
        const skus = Array.isArray(vo.skus) ? vo.skus : []
        for (const entry of skus) {
          const sku = entry?.productSku || {}
          const skuId = Number(sku.productSkuId?.id || 0)
          const price = Number(sku.productSkuPrice?.price || 0)
          const stock = Number(sku.productSkuStock?.stock || 0)
          if (!Number.isFinite(price) || price <= 0) add('sku_price_invalid', 'critical', 'SKU 价格异常', '价格=' + price, skuId)
          if (!Number.isFinite(stock) || stock < 0) add('sku_stock_invalid', 'critical', 'SKU 库存异常', '库存=' + stock, skuId)
          else if (stock === 0) add('sku_stock_zero', 'warning', 'SKU 库存为 0', '库存=0', skuId)
          else if (stock > 100000) add('sku_stock_abnormal', 'info', 'SKU 库存异常大', '库存=' + stock, skuId)
        }
        if (Number(vo.saleType || 1) === 2) {
          let presaleReady = false
          try {
            const parsed = JSON.parse(String(vo.shippingTimeX || ''))
            presaleReady = Number(parsed?.code) === 2 && Array.isArray(parsed.value) && parsed.value.length >= 2 && Boolean(parsed.value[0]) && Boolean(parsed.value[1]) && Number(vo.deliveryTime || 0) > 0 && Number(vo.deliveryEndTime || 0) > 0
          } catch {}
          if (!presaleReady) add('blocked_presale', 'critical', '预售配置不完整', 'saleType=2 但预售/配送时间不完整')
        }
      } catch (error) {
        add('read_error', 'critical', '商品详情读取失败', error instanceof Error ? error.message : String(error))
      }
      const deduction = issues.reduce((sum, issue) => sum + (issue.severity === 'critical' ? 20 : issue.severity === 'warning' ? 8 : 3), 0)
      items.push({
        storeId: variant.storeId,
        storeName: variant.storeName || variant.storeId,
        spuId: variant.spuId,
        name: variant.name || '',
        score: Math.max(0, 100 - deduction),
        issues,
      })
    }
    const flat = items.flatMap(item => item.issues)
    const byType = {}
    const bySeverity = {}
    for (const issue of flat) {
      byType[issue.type] = (byType[issue.type] || 0) + 1
      bySeverity[issue.severity] = (bySeverity[issue.severity] || 0) + 1
    }
    const crossStore = []
    for (const group of master.groups || []) {
      const variants = (group.variants || []).filter(variant => storeIds.includes(variant.storeId))
      const uniqueStores = [...new Set(variants.map(variant => variant.storeId))]
      if (uniqueStores.length < 2) continue
      const categories = [...new Set(variants.map(variant => String(variant.category || '').trim()).filter(Boolean))]
      if (categories.length > 1) {
        crossStore.push({
          canonicalId: String(group.canonicalId || group.id || ''),
          name: String(group.name || ''),
          type: 'cross_store_category_mismatch',
          severity: 'warning',
          stores: uniqueStores,
          values: categories,
          evidence: categories.join(' / '),
        })
      }
      const prices = variants.map(variant => Number(variant.priceMin || 0)).filter(value => value > 0)
      if (prices.length >= 2) {
        const minPrice = Math.min(...prices)
        const maxPrice = Math.max(...prices)
        if (minPrice > 0 && maxPrice / minPrice > 1.3) {
          crossStore.push({
            canonicalId: String(group.canonicalId || group.id || ''),
            name: String(group.name || ''),
            type: 'cross_store_price_spread',
            severity: 'warning',
            stores: uniqueStores,
            values: variants.map(variant => ({ storeId: variant.storeId, spuId: variant.spuId, priceMin: Number(variant.priceMin || 0) })),
            evidence: '最低价 ' + minPrice + ' / 最高价 ' + maxPrice,
          })
        }
      }
    }
    return {
      generatedAt: now(),
      scanned: items.length,
      stores: storeIds,
      summary: { total: flat.length, byType, bySeverity, crossStore: crossStore.length, blocked: 3 },
      blockedFields: [
        { field: 'presale', label: '预售', reason: '平台日期面板自动化无法稳定写入', evidence: '连续 3 轮取消，商品保持 saleType=1' },
        { field: 'skuSpecRename', label: 'SKU 规格写入', reason: 'tagList / category 校验失败', evidence: '写入后 verified=false，已撤回 specRename 分支' },
        { field: 'saleTimeRange', label: '指定时间段售卖', reason: 'shippingTimeX 区间结构未验证', evidence: '仅验证指定时间点开售 code=2 单点' },
      ],
      crossStore,
      items,
    }
  }

  async loadIssueNotes() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.issueNoteFile, 'utf8'))
      return raw?.notes !== null && typeof raw?.notes === 'object' ? raw.notes : {}
    } catch { return {} }
  }

  async listIssueNotes() {
    return { notes: await this.loadIssueNotes() }
  }

  async setIssueNote(id, input = {}) {
    const issueId = String(id || '').trim()
    if (issueId === '') throw new UserError('issueId 必填')
    const notes = await this.loadIssueNotes()
    const status = input.status === undefined ? (notes[issueId]?.status || 'open') : String(input.status)
    if (['open', 'manual', 'resolved'].includes(status) === false) throw new UserError('status 必须是 open/manual/resolved')
    const note = String(input.note || '').slice(0, 2000)
    if (status === 'open' && note === '') delete notes[issueId]
    else notes[issueId] = { id: issueId, status, note, by: String(input.by || 'operator').slice(0, 80), at: now() }
    await fsp.writeFile(this.issueNoteFile, JSON.stringify({ version: 1, notes }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { note: notes[issueId] || null }
  }

  async loadChangeSets() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productChangeSetFile, 'utf8'))
      return Array.isArray(raw?.changeSets) ? raw.changeSets : []
    } catch { return [] }
  }

  async saveChangeSets(changeSets) {
    await fsp.writeFile(this.productChangeSetFile, JSON.stringify({ version: 1, changeSets: (changeSets || []).slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async createChangeSet(input = {}) {
    const actions = (Array.isArray(input.actions) ? input.actions : []).map(item => ({
      kind: String(item?.kind || '').trim(),
      storeId: String(item?.storeId || '').trim(),
      spuId: Number(item?.spuId) || 0,
      skuId: Number(item?.skuId) || 0,
      before: item?.before === undefined ? null : item.before,
      value: item?.value === undefined ? null : item.value,
    })).filter(item => item.kind && item.storeId)
    if (actions.length === 0) throw new UserError('ChangeSet 至少需要一个动作')
    const idempotencyKey = String(input.idempotencyKey || '').trim()
    const changeSets = await this.loadChangeSets()
    if (idempotencyKey !== '') {
      const existing = changeSets.find(item => item.idempotencyKey === idempotencyKey && ['draft', 'previewed', 'approved'].includes(item.status))
      if (existing) return existing
    }
    const allowed = new Set(['stock', 'price', 'shelf', 'title', 'detail'])
    const warnings = []
    for (const action of actions) {
      if (!allowed.has(action.kind)) warnings.push('不支持的动作：' + action.kind)
      if (['stock', 'price', 'shelf'].includes(action.kind) && !action.skuId) warnings.push(action.kind + ' 缺少 skuId')
      if (['title', 'detail'].includes(action.kind) && !action.spuId) warnings.push(action.kind + ' 缺少 spuId')
      if (action.kind === 'stock' || action.kind === 'price') {
        if (!Number.isFinite(Number(action.value))) warnings.push(action.kind + ' value 必须是数字')
      }
    }
    const changeSet = {
      id: 'cs-' + now() + '-' + Math.random().toString(36).slice(2, 6),
      title: String(input.title || '未命名变更集'),
      issueIds: (Array.isArray(input.issueIds) ? input.issueIds : []).map(String).filter(Boolean),
      actions,
      riskLevel: actions.some(action => ['title', 'detail'].includes(action.kind)) ? 'high' : 'medium',
      status: 'draft',
      warnings,
      preview: null,
      approvals: [],
      runs: [],
      createdAt: now(),
      updatedAt: now(),
      idempotencyKey,
      requestedBy: String(input.requestedBy || 'agent'),
    }
    changeSets.unshift(changeSet)
    await this.saveChangeSets(changeSets)
    return changeSet
  }

  planIssueAction(row = {}) {
    const type = String(row.type || '').trim()
    const storeId = String(row.storeId || '').trim()
    const spuId = Number(row.spuId) || 0
    const skuId = Number(row.skuId) || 0
    if (!type || !storeId) throw new UserError('type 和 storeId 必填')
    const rule = issueRemediation(type)
    if (rule === null) throw new UserError('未知问题类型：' + type)
    if (rule.mode === 'manual' || rule.mode === 'blocked' || rule.mode === 'retry') {
      throw new UserError('该问题需' + (rule.mode === 'blocked' ? '阻断处理：' : rule.mode === 'retry' ? '重新读取：' : '人工处理：') + (rule.reason || rule.label))
    }
    if (rule.crossStore === true) throw new UserError('跨店价格问题请使用跨店对齐草稿')
    let value = row.value
    if ((value === undefined || value === null || String(value).trim() === '') && rule.defaultValue !== undefined) value = rule.defaultValue
    const kind = rule.actionKind
    if (kind === 'stock') {
      value = Number(value)
      if (!Number.isFinite(value) || value < 0 || value > 99999) throw new UserError('库存目标值必须在 0–99999')
    } else if (kind === 'price') {
      value = Number(value)
      if (!Number.isFinite(value) || value <= 0) throw new UserError('价格目标值必须大于 0')
    } else if (kind === 'title') {
      value = String(value === undefined || value === null ? '' : value).trim()
      if (value.length < 8 || value.length > 45) throw new UserError('标题目标值需为 8–45 字')
    } else if (kind === 'detail') {
      value = String(value === undefined || value === null ? '' : value).trim()
      if (value === '') throw new UserError('文字详情目标值不能为空')
      if (value.length > 200) throw new UserError('文字详情不能超过 200 个字符')
    } else {
      throw new UserError('该问题没有可用的写入动作：' + type)
    }
    this.assertTestStore(storeId)
    const issueId = String(row.issueId || ('issue-' + storeId + '-' + spuId + '-' + type + '-' + (skuId || 0)))
    return {
      action: { kind, storeId, spuId, skuId, before: row.before === undefined ? null : row.before, value },
      issueId,
      rule,
    }
  }

  async createChangeSetFromIssue(input = {}) {
    const plan = this.planIssueAction(input)
    return this.createChangeSet({
      title: '问题修复：' + plan.rule.label,
      issueIds: [plan.issueId],
      actions: [plan.action],
      idempotencyKey: 'issue:' + plan.issueId + ':' + plan.action.kind + ':' + String(plan.action.value),
      requestedBy: 'issue-center',
    })
  }

  async createChangeSetFromIssues(input = {}) {
    const rows = Array.isArray(input.issues) ? input.issues : []
    if (rows.length === 0) throw new UserError('至少选择一个问题')
    if (rows.length > 50) throw new UserError('单次最多 50 个问题')
    const actions = []
    const issueIds = []
    for (const row of rows) {
      const plan = this.planIssueAction(row)
      actions.push(plan.action)
      issueIds.push(plan.issueId)
    }
    const signature = issueIds.slice().sort().join('|')
    const changeSet = await this.createChangeSet({
      title: '批量问题修复（' + actions.length + ' 项）',
      issueIds,
      actions,
      idempotencyKey: 'batch:' + signature,
      requestedBy: 'issue-center-batch',
    })
    return this.previewChangeSet(changeSet.id)
  }

  async createChangeSetFromCrossStore(input = {}) {
    const name = String(input.name || '').trim()
    const values = (Array.isArray(input.values) ? input.values : []).map(item => ({
      storeId: String(item?.storeId || '').trim(),
      spuId: Number(item?.spuId) || 0,
      priceMin: Number(item?.priceMin) || 0,
    })).filter(item => item.storeId && item.spuId && item.priceMin > 0)
    if (!name || values.length < 2) throw new UserError('跨店价格修复至少需要两个有效门店价格')
    const prices = values.map(item => item.priceMin)
    const targetPrice = input.targetPrice === undefined ? Math.min(...prices) : Number(input.targetPrice)
    if (!Number.isFinite(targetPrice) || targetPrice <= 0) throw new UserError('targetPrice 必须大于 0')
    const actions = []
    for (const item of values) {
      this.assertTestStore(item.storeId)
      if (item.priceMin === targetPrice) continue
      const detail = await this.readProductDetail(item.storeId, item.spuId)
      const skus = (detail?.data?.uniProductVo?.skus || []).map(entry => entry?.productSku || {})
      const matched = skus.find(sku => Math.abs(Number(sku.productSkuPrice?.price || 0) - item.priceMin) < 0.01) || skus[0]
      if (!matched) throw new UserError('找不到门店 SKU：' + item.storeId)
      actions.push({
        kind: 'price',
        storeId: item.storeId,
        spuId: item.spuId,
        skuId: Number(matched.productSkuId?.id || 0),
        before: Number(matched.productSkuPrice?.price || 0),
        value: targetPrice,
      })
    }
    if (actions.length === 0) throw new UserError('所有门店价格已一致，无需修复')
    const changeSet = await this.createChangeSet({
      title: '跨店价格对齐：' + name,
      issueIds: ['cross-store-price:' + name],
      actions,
      requestedBy: 'cross-store-preview',
    })
    return this.previewChangeSet(changeSet.id)
  }

  async previewChangeSet(id) {
    const changeSets = await this.loadChangeSets()
    const changeSet = changeSets.find(item => item.id === id || item.id === String(id))
    if (!changeSet) throw new UserError('ChangeSet 不存在')
    if (changeSet.status !== 'draft' && changeSet.status !== 'previewed') throw new UserError('ChangeSet 状态不可预览：' + changeSet.status)
    changeSet.status = 'previewed'
    changeSet.preview = {
      actionCount: changeSet.actions.length,
      before: changeSet.actions.map(action => ({ kind: action.kind, storeId: action.storeId, spuId: action.spuId, skuId: action.skuId, before: action.before })),
      after: changeSet.actions.map(action => ({ kind: action.kind, storeId: action.storeId, spuId: action.spuId, skuId: action.skuId, value: action.value })),
      warnings: changeSet.warnings,
      requiresConfirmation: true,
      generatedAt: now(),
    }
    changeSet.updatedAt = now()
    await this.saveChangeSets(changeSets)
    return changeSet
  }

  async executeChangeSet(id, input = {}) {
    if (input.confirm !== true) throw new UserError('执行 ChangeSet 必须显式 confirm=true')
    const changeSets = await this.loadChangeSets()
    const changeSet = changeSets.find(item => item.id === id || item.id === String(id))
    if (!changeSet) throw new UserError('ChangeSet 不存在')
    if (!['previewed', 'approved'].includes(changeSet.status)) throw new UserError('ChangeSet 状态不可执行：' + changeSet.status)
    for (const action of changeSet.actions) this.assertTestStore(action.storeId)
    let snapshotChanged = false
    for (const action of changeSet.actions) {
      if (action.kind !== 'title' && action.kind !== 'detail') continue
      const preflight = await this.preflightContentAction(action)
      if (action.before === null || action.before === undefined || String(action.before) === '') {
        action.before = preflight.before
        snapshotChanged = true
      }
    }
    if (snapshotChanged) {
      changeSet.updatedAt = now()
      await this.saveChangeSets(changeSets)
    }
    changeSet.status = 'running'
    changeSet.updatedAt = now()
    await this.saveChangeSets(changeSets)
    const runs = []
    for (const action of changeSet.actions) {
      const run = { kind: action.kind, storeId: action.storeId, spuId: action.spuId, skuId: action.skuId, before: action.before, value: action.value, status: 'failed', approvalId: '', verified: false, error: '' }
      try {
        if (['stock', 'price', 'shelf'].includes(action.kind)) {
          const dry = await this.productWriteDryRun({ storeId: action.storeId, skuId: action.skuId, action: action.kind, value: action.value, requestedBy: 'change-set' })
          const result = await this.approveProductWrite(dry.approval.id, { confirm: true })
          run.approvalId = dry.approval.id
          run.verified = result.verified === true
          run.readback = result.readback || null
        } else if (action.kind === 'title') {
          const dry = await this.productTitleDryRun({ storeId: action.storeId, spuId: action.spuId, title: String(action.value || ''), requestedBy: 'change-set' })
          const result = await this.approveProductTitleWrite(dry.approval.id, { confirm: true })
          run.approvalId = dry.approval.id
          run.verified = result.verified === true
          run.readback = result.approval?.readback || null
        } else if (action.kind === 'detail') {
          const dry = await this.productDetailDryRun({ storeId: action.storeId, spuId: action.spuId, text: String(action.value || ''), requestedBy: 'change-set' })
          const result = await this.approveProductDetailWrite(dry.approval.id, { confirm: true })
          run.approvalId = dry.approval.id
          run.verified = result.verified === true
          run.readback = result.approval?.readback || null
        } else {
          run.error = '不支持的动作：' + action.kind
        }
        run.status = run.verified ? 'verified' : 'failed'
      } catch (error) {
        run.error = error instanceof Error ? error.message : String(error)
      }
      runs.push(run)
    }
    changeSet.runs = runs
    changeSet.status = runs.every(run => run.verified) ? 'verified' : (runs.some(run => run.verified) ? 'partial' : 'failed')
    changeSet.updatedAt = now()
    await this.saveChangeSets(changeSets)
    return changeSet
  }

  async rollbackChangeSet(id, input = {}) {
    if (input.confirm !== true) throw new UserError('回滚 ChangeSet 必须显式 confirm=true')
    const changeSets = await this.loadChangeSets()
    const changeSet = changeSets.find(item => item.id === id || item.id === String(id))
    if (!changeSet) throw new UserError('ChangeSet 不存在')
    if (!['verified', 'partial', 'failed'].includes(changeSet.status)) throw new UserError('ChangeSet 状态不可回滚：' + changeSet.status)
    const rollbackRuns = []
    for (const action of changeSet.actions) {
      const run = { kind: action.kind, storeId: action.storeId, spuId: action.spuId, skuId: action.skuId, target: action.before, status: 'failed', approvalId: '', verified: false, error: '' }
      if (action.before === null || action.before === undefined) { run.error = '缺少 before 值，跳过'; rollbackRuns.push(run); continue }
      try {
        if (['stock', 'price', 'shelf'].includes(action.kind)) {
          const dry = await this.productWriteDryRun({ storeId: action.storeId, skuId: action.skuId, action: action.kind, value: action.before, requestedBy: 'change-set-rollback' })
          const result = await this.approveProductWrite(dry.approval.id, { confirm: true })
          run.approvalId = dry.approval.id
          run.verified = result.verified === true
          run.readback = result.readback || null
        } else if (action.kind === 'title') {
          const dry = await this.productTitleDryRun({ storeId: action.storeId, spuId: action.spuId, title: String(action.before), requestedBy: 'change-set-rollback' })
          const result = await this.approveProductTitleWrite(dry.approval.id, { confirm: true })
          run.approvalId = dry.approval.id
          run.verified = result.verified === true
          run.readback = result.approval?.readback || null
        } else if (action.kind === 'detail') {
          const dry = await this.productDetailDryRun({ storeId: action.storeId, spuId: action.spuId, text: String(action.before), requestedBy: 'change-set-rollback' })
          const result = await this.approveProductDetailWrite(dry.approval.id, { confirm: true })
          run.approvalId = dry.approval.id
          run.verified = result.verified === true
          run.readback = result.approval?.readback || null
        } else {
          run.error = '不支持的动作：' + action.kind
        }
        run.status = run.verified ? 'verified' : 'failed'
      } catch (error) {
        run.error = error instanceof Error ? error.message : String(error)
      }
      rollbackRuns.push(run)
    }
    changeSet.rollbackRuns = rollbackRuns
    changeSet.status = rollbackRuns.every(run => run.verified) ? 'rolled_back' : (rollbackRuns.some(run => run.verified) ? 'rollback_partial' : 'rollback_failed')
    changeSet.updatedAt = now()
    await this.saveChangeSets(changeSets)
    return changeSet
  }

  async loadChangeSetJobs() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productChangeSetJobsFile, 'utf8'))
      return Array.isArray(raw?.jobs) ? raw.jobs : []
    } catch { return [] }
  }

  async saveChangeSetJobs(jobs) {
    await fsp.writeFile(this.productChangeSetJobsFile, JSON.stringify({ version: 1, jobs: (jobs || []).slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async startChangeSetJob(id, operation, input = {}) {
    if (input.confirm !== true) throw new UserError('启动 ChangeSet 任务必须显式 confirm=true')
    const op = operation === 'rollback' ? 'rollback' : 'execute'
    const changeSets = await this.loadChangeSets()
    const changeSet = changeSets.find(item => item.id === id || item.id === String(id))
    if (!changeSet) throw new UserError('ChangeSet 不存在')
    if (op === 'execute' && changeSet.status === 'draft') {
      const previewed = await this.previewChangeSet(changeSet.id)
      changeSet.status = previewed.status
    }
    if (op === 'execute' && !['previewed', 'approved'].includes(changeSet.status)) throw new UserError('ChangeSet 状态不可执行：' + changeSet.status)
    if (op === 'rollback' && !['verified', 'partial', 'failed'].includes(changeSet.status)) throw new UserError('ChangeSet 状态不可回滚：' + changeSet.status)
    const jobs = await this.loadChangeSetJobs()
    const running = jobs.find(job => job.changeSetId === changeSet.id && ['queued', 'running'].includes(job.status))
    if (running) throw new UserError('该 ChangeSet 已有运行中的任务：' + running.id)
    const job = {
      id: 'csj-' + now() + '-' + Math.random().toString(36).slice(2, 6),
      changeSetId: changeSet.id,
      operation: op,
      status: 'queued',
      createdAt: now(),
      startedAt: 0,
      finishedAt: 0,
      result: null,
      error: '',
      attempts: 0,
      requestedBy: String(input.requestedBy || 'agent'),
    }
    jobs.unshift(job)
    await this.saveChangeSetJobs(jobs)
    setTimeout(() => { this.runChangeSetJob(job.id).catch(() => {}) }, 0)
    return job
  }

  async runChangeSetJob(jobId) {
    const jobs = await this.loadChangeSetJobs()
    const job = jobs.find(item => item.id === jobId)
    if (!job || !['queued', 'running'].includes(job.status)) return job
    job.status = 'running'
    job.startedAt = now()
    job.attempts = Number(job.attempts || 0) + 1
    await this.saveChangeSetJobs(jobs)
    try {
      const changeSet = job.operation === 'rollback'
        ? await this.rollbackChangeSet(job.changeSetId, { confirm: true })
        : await this.executeChangeSet(job.changeSetId, { confirm: true })
      job.result = {
        changeSetStatus: changeSet.status,
        runs: changeSet.runs || [],
        rollbackRuns: changeSet.rollbackRuns || [],
      }
      job.status = changeSet.status === 'verified' || changeSet.status === 'rolled_back'
        ? 'succeeded'
        : changeSet.status === 'partial'
          ? 'partial'
          : 'failed'
      job.error = job.status === 'failed' ? 'ChangeSet 执行未通过' : ''
    } catch (error) {
      job.status = 'failed'
      job.error = error instanceof Error ? error.message : String(error)
    }
    job.finishedAt = now()
    await this.saveChangeSetJobs(jobs)
    return job
  }

  async recoverInterruptedChangeSetJobs() {
    const jobs = await this.loadChangeSetJobs()
    let recovered = 0
    for (const job of jobs) {
      if (job.status !== 'queued' && job.status !== 'running') continue
      job.status = 'interrupted'
      job.error = '进程重启，任务中断；可手动重试'
      job.finishedAt = now()
      recovered += 1
    }
    if (recovered > 0) await this.saveChangeSetJobs(jobs)
    return { recovered, total: jobs.length }
  }

  async retryChangeSetJob(jobId, input = {}) {
    if (input.confirm !== true) throw new UserError('重试 ChangeSet 任务必须显式 confirm=true')
    const jobs = await this.loadChangeSetJobs()
    const job = jobs.find(item => item.id === jobId)
    if (!job) throw new UserError('ChangeSet 任务不存在')
    if (!['failed', 'partial'].includes(job.status)) throw new UserError('只有失败/部分成功任务可重试：' + job.status)
    const changeSets = await this.loadChangeSets()
    const changeSet = changeSets.find(item => item.id === job.changeSetId)
    if (!changeSet) throw new UserError('ChangeSet 不存在')
    if (job.operation === 'rollback') changeSet.status = 'verified'
    else changeSet.status = 'previewed'
    await this.saveChangeSets(changeSets)
    job.status = 'queued'
    job.error = ''
    job.finishedAt = 0
    await this.saveChangeSetJobs(jobs)
    setTimeout(() => { this.runChangeSetJob(job.id).catch(() => {}) }, 0)
    return job
  }

  async productMaster(input = {}) {
    if (input.rebuild === true) this.productStore.rebuildCanonical()
    else if (!this.productStore.listCanonical({ limit: 1 }).length) this.productStore.rebuildCanonical()
    const groups = this.productStore.listCanonical({ keyword: input.keyword || '', limit: input.limit || 500 })
    return {
      groups: groups.map(group => ({
        ...group,
        variants: group.variants.map(variant => ({ ...variant, storeName: this.findStore(variant.storeId)?.name || variant.storeId })),
      })),
    }
  }

  productDbSkus(query = {}) {
    return this.productStore.listSkus(query)
  }

  productCategories(storeId = '') {
    const rows = this.productStore.listSkus({ storeId, limit: 500 })
    return [...new Set(rows.map(row => row.category).filter(Boolean))].sort()
  }

  async productTags(storeId = '') {
    return this.readStoreProductTags(String(storeId || ''))
  }

  async productAttributes(storeId = '', spuId = 0) {
    const options = await this.readProductAttributeOptions(String(storeId || ''), Number(spuId) || 0)
    return { attributes: options || [] }
  }

  async loadProductRules() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productRuleFile, 'utf8'))
      return Array.isArray(raw?.rules) ? raw.rules : []
    } catch { return [] }
  }

  async saveProductRules(rules) {
    await fsp.writeFile(this.productRuleFile, JSON.stringify({ version: 1, rules: rules.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async createProductRule(input = {}) {
    if (input.confirm !== true) throw new UserError('创建自动规则必须显式 confirm=true')
    const action = ['price', 'stock', 'shelf'].includes(input.action) ? input.action : ''
    if (!action) throw new UserError('规则动作必须是 price / stock / shelf')
    const conditions = input.conditions && typeof input.conditions === 'object' ? input.conditions : {}
    if (Object.keys(conditions).length === 0) throw new UserError('规则至少需要一个条件')
    const rules = await this.loadProductRules()
    const rule = {
      id: 'rule-' + now() + '-' + Math.random().toString(36).slice(2, 6),
      name: String(input.name || action + ' 自动规则'),
      action,
      value: Number(input.value),
      conditions,
      stores: Array.isArray(input.stores) ? input.stores.map(String).filter(Boolean) : [],
      skus: Array.isArray(input.skus) ? input.skus.map(Number).filter(Boolean) : [],
      enabled: input.enabled !== false,
      window: /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(String(input.window || '')) ? String(input.window) : '00:00-23:59',
      maxPerDay: Math.max(1, Math.min(10, Number(input.maxPerDay) || 1)),
      intervalMinutes: Math.max(0, Math.min(1440, Number(input.intervalMinutes) || 0)),
      maxItems: Math.max(1, Math.min(50, Number(input.maxItems) || 10)),
      expiresAt: Number(input.expiresAt) || now() + 7 * 86400000,
      createdAt: now(), lastRunDate: '', lastRunAt: 0, lastStatus: '', lastError: '', lastApprovalId: '', runDate: '', runCount: 0,
    }
    rules.unshift(rule)
    await this.saveProductRules(rules)
    return rule
  }

  withinRuleWindow(window) {
    const match = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(window || '')
    if (!match) return true
    const nowText = String(new Date().getHours()).padStart(2, '0') + ':' + String(new Date().getMinutes()).padStart(2, '0')
    return match[1] <= match[2] ? nowText >= match[1] && nowText <= match[2] : nowText >= match[1] || nowText <= match[2]
  }

  async certificationLevel(platform, action) {
    const status = await this.capabilityStatus()
    return Math.max(0, ...status.active.filter(item => item.platform === platform && (item.action === action || item.action === 'all')).map(item => Number(item.level) || 0))
  }

  async runProductRule(id, input = {}) {
    const rules = await this.loadProductRules()
    const rule = rules.find(item => item.id === id)
    if (!rule) throw new UserError('商品规则不存在')
    if (rule.enabled !== true) throw new UserError('商品规则已停用')
    await this.assertWritesAllowed()
    if (rule.expiresAt && rule.expiresAt < now()) { rule.enabled = false; rule.lastStatus = 'expired'; await this.saveProductRules(rules); throw new UserError('商品规则已过期') }
    if (input.force !== true && !this.withinRuleWindow(rule.window)) return { rule, skipped: true, reason: '不在执行时段' }
    const today = new Date().toISOString().slice(0, 10)
    const runCountToday = rule.runDate === today ? Number(rule.runCount) || 0 : 0
    if (input.force !== true && runCountToday >= rule.maxPerDay) return { rule, skipped: true, reason: '今日已达执行次数' }
    if (input.force !== true && rule.intervalMinutes > 0 && now() - (rule.lastRunAt || 0) < rule.intervalMinutes * 60000) return { rule, skipped: true, reason: '未到执行间隔' }
    const level = await this.certificationLevel('meituan', rule.action)
    if (level < 6) throw new UserError('该动作未达到 L6 认证，不能启用自动规则')
    const rows = this.productStore.listSkus({ limit: 5000 })
    const conditions = rule.conditions || {}
    const candidates = rows.filter(row => {
      if (rule.stores.length && !rule.stores.includes(row.storeId)) return false
      if (rule.skus.length && !rule.skus.includes(Number(row.skuId))) return false
      if (conditions.stockBelow !== undefined && Number(row.stock) >= Number(conditions.stockBelow)) return false
      if (conditions.stockAbove !== undefined && Number(row.stock) <= Number(conditions.stockAbove)) return false
      if (conditions.priceBelow !== undefined && Number(row.price) >= Number(conditions.priceBelow)) return false
      if (conditions.priceAbove !== undefined && Number(row.price) <= Number(conditions.priceAbove)) return false
      if (conditions.sellStatus !== undefined && Number(row.sellStatus) !== Number(conditions.sellStatus)) return false
      return true
    }).slice(0, rule.maxItems)
    if (candidates.length === 0) {
      rule.lastRunDate = today
      rule.lastRunAt = now()
      rule.lastStatus = 'no_match'
      rule.lastError = ''
      await this.saveProductRules(rules)
      return { rule, skipped: true, reason: '没有命中商品' }
    }
    const items = candidates.map(row => ({ storeId: row.storeId, skuId: row.skuId, spuId: row.spuId }))
    const dry = await this.productBatchWriteDryRun({ items, action: rule.action, value: rule.value, allowMultiStore: true, requestedBy: 'rule:' + rule.id })
    const result = await this.approveProductBatchWrite(dry.approval.id, { confirm: true })
    rule.lastRunDate = today
    rule.lastRunAt = now()
    rule.runDate = today
    rule.runCount = runCountToday + 1
    rule.lastStatus = result.approval.status
    rule.lastApprovalId = result.approval.id
    rule.lastError = result.totals.failed ? '存在失败项' : ''
    await this.saveProductRules(rules)
    if (result.totals.failed) await this.raiseAlert({ level: 'error', code: 'PRODUCT_RULE_PARTIAL', message: rule.name + ' 执行存在失败项', context: result.totals })
    return { rule, approval: result.approval, totals: result.totals }
  }

  async checkProductRules() {
    const rules = await this.loadProductRules()
    for (const rule of rules) {
      if (rule.enabled !== true) continue
      if (!this.withinRuleWindow(rule.window)) continue
      try { await this.runProductRule(rule.id, { force: false }) } catch (error) {
        rule.lastStatus = 'failed'
        rule.lastError = error instanceof Error ? error.message : String(error)
        await this.saveProductRules(rules)
      }
    }
  }

  async loadProductPlans() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productPlanFile, 'utf8'))
      return Array.isArray(raw?.plans) ? raw.plans : []
    } catch {
      return []
    }
  }

  async saveProductPlans(plans) {
    await fsp.writeFile(this.productPlanFile, JSON.stringify({ version: 1, plans: plans.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async createProductPlan(input = {}) {
    if (input.confirm !== true) throw new UserError('创建自动计划必须显式 confirm=true')
    const action = ['price', 'stock', 'shelf'].includes(input.action) ? input.action : ''
    if (!action) throw new UserError('计划动作必须是 price / stock / shelf')
    const value = Number(input.value)
    if (!Number.isFinite(value)) throw new UserError('计划值必须是数字')
    const items = (Array.isArray(input.items) ? input.items : []).slice(0, 50).map(item => ({ storeId: String(item.storeId || ''), skuId: Number(item.skuId) || 0 })).filter(item => item.storeId && item.skuId)
    if (items.length === 0) throw new UserError('计划至少需要一个 SKU')
    const plans = await this.loadProductPlans()
    const plan = {
      id: 'plan-' + now() + '-' + Math.random().toString(36).slice(2, 6),
      name: String(input.name || action + ' 自动计划'),
      action, value, items,
      dailyAt: /^\d{2}:\d{2}$/.test(String(input.dailyAt || '')) ? String(input.dailyAt) : '02:00',
      enabled: true,
      autoRetry: input.autoRetry === true,
      retryLimit: Math.max(0, Math.min(3, Number(input.retryLimit) || 1)),
      startStores: input.startStores === true,
      expiresAt: Number(input.expiresAt) || now() + 7 * 86400000,
      createdAt: now(), lastRunDate: '', lastRunAt: 0, lastStatus: '', lastError: '', lastApprovalId: '', lastAttempts: 0, runningAt: 0,
    }
    plans.unshift(plan)
    await this.saveProductPlans(plans)
    return plan
  }

  async runProductPlan(id, input = {}) {
    const plans = await this.loadProductPlans()
    const plan = plans.find(item => item.id === id)
    if (!plan) throw new UserError('商品计划不存在')
    if (plan.enabled !== true) throw new UserError('商品计划已停用')
    if (plan.expiresAt && plan.expiresAt < now()) { plan.status = 'expired'; await this.saveProductPlans(plans); throw new UserError('商品计划已过期') }
    await this.assertWritesAllowed()
    const today = new Date().toISOString().slice(0, 10)
    if (input.force !== true) {
      if (plan.lastRunDate === today) return { plan, skipped: true, reason: '今日已执行' }
      const nowText = String(new Date().getHours()).padStart(2, '0') + ':' + String(new Date().getMinutes()).padStart(2, '0')
      if (nowText < plan.dailyAt) return { plan, skipped: true, reason: '未到执行时间' }
    }
    const dry = await this.productBatchWriteDryRun({ items: plan.items, action: plan.action, value: plan.value, allowMultiStore: true, requestedBy: 'plan:' + plan.id })
    plan.runningAt = now()
    plan.lastStatus = 'running'
    await this.saveProductPlans(plans)
    if (plan.startStores === true) {
      for (const storeId of [...new Set(plan.items.map(item => item.storeId))]) {
        try { await this.startStore(storeId); await new Promise(resolve => setTimeout(resolve, 1800)) } catch (error) { plan.lastError = String(error.message || error) }
      }
    }
    let result = await this.approveProductBatchWrite(dry.approval.id, { confirm: true })
    let attempts = 1
    while (plan.autoRetry === true && result.totals.failed > 0 && attempts <= plan.retryLimit) {
      await new Promise(resolve => setTimeout(resolve, 1000))
      const retryDry = await this.productBatchWriteDryRun({ items: plan.items, action: plan.action, value: plan.value, allowMultiStore: true, requestedBy: 'plan-retry:' + plan.id })
      result = await this.approveProductBatchWrite(retryDry.approval.id, { confirm: true })
      attempts += 1
    }
    plan.lastRunDate = today
    plan.lastRunAt = now()
    plan.lastStatus = result.approval.status
    plan.lastApprovalId = result.approval.id
    plan.lastAttempts = attempts
    plan.lastError = result.totals.failed ? '存在失败项' : ''
    plan.runningAt = 0
    await this.saveProductPlans(plans)
    if (result.totals.failed) await this.raiseAlert({ level: 'error', code: 'PRODUCT_PLAN_PARTIAL', message: plan.name + ' 执行存在失败项', context: result.totals })
    return { plan, approval: result.approval, totals: result.totals }
  }

  async checkProductPlans() {
    const plans = await this.loadProductPlans()
    for (const plan of plans) {
      if (plan.enabled !== true) continue
      if (plan.expiresAt && plan.expiresAt < now()) {
        plan.status = 'expired'
        plan.enabled = false
        await this.saveProductPlans(plans)
        continue
      }
      try { await this.runProductPlan(plan.id, { force: false }) } catch (error) { plan.lastError = error instanceof Error ? error.message : String(error) }
    }
  }

  async ensureProductPage(storeId) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('门店未运行，请先启动门店')
    if (!String(session.currentUrl || '').includes('product/page/list')) {
      await withTimeout(session.cdp.send('Runtime.evaluate', { expression: "location.href='https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list'", returnByValue: true }), 8000, '切换商品页')
      await new Promise(resolve => setTimeout(resolve, 3500))
    }
    return session
  }

  async productCategoryBatchPreview(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const categoryId = Number(input.categoryId) || 0
    if (!storeId || !categoryId) throw new UserError('storeId 和 categoryId 必填')
    const items = (Array.isArray(input.items) ? input.items : []).slice(0, 20)
    if (items.length === 0) throw new UserError('至少选择一个 SPU')
    const spuIds = [...new Set(items.map(item => Number(item.spuId || item) || 0).filter(Boolean))]
    const results = []
    for (const spuId of spuIds) {
      try {
        const preflight = await this.productCategoryPreflight(storeId, spuId, categoryId)
        results.push({ spuId, ...preflight })
      } catch (error) {
        results.push({ spuId, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { storeId, categoryId, results, totals: { total: results.length, blocked: results.filter(item => item.error).length } }
  }

  async productCategoryBatchApply(input = {}) {
    if (input.confirm !== true) throw new UserError('批量归类必须显式 confirm=true')
    const storeId = String(input.storeId || '').trim()
    const categoryId = Number(input.categoryId) || 0
    const categoryName = String(input.categoryName || '').trim()
    const items = (Array.isArray(input.items) ? input.items : []).slice(0, 20)
    if (!storeId || !categoryId || items.length === 0) throw new UserError('storeId、categoryId 和 items 必填')
    const spuIds = [...new Set(items.map(item => Number(item.spuId || item) || 0).filter(Boolean))]
    const jobs = []
    for (const spuId of spuIds) {
      try {
        const dry = await this.productCategoryDryRun({ storeId, spuId, categoryId, categoryName, requestedBy: 'category-batch' })
        const job = await this.startProductBatchJob(dry.approval.id, 'category-batch')
        jobs.push({ spuId, approvalId: dry.approval.id, jobId: job.id, status: job.status })
      } catch (error) {
        jobs.push({ spuId, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { storeId, categoryId, jobs }
  }

  async rbacConfig() {
    try {
      const raw = JSON.parse((await fsp.readFile(this.rbacFile, 'utf8')).replace(/^\uFEFF/, ''))
      return {
        defaultRole: String(raw.defaultRole || 'admin'),
        roles: raw.roles && typeof raw.roles === 'object' ? raw.roles : {},
        users: Array.isArray(raw.users) ? raw.users.filter(user => user && user.token && user.role).map(user => ({ name: String(user.name || ''), role: String(user.role), token: String(user.token), stores: Array.isArray(user.stores) ? user.stores.map(String) : [] })) : [],
      }
    } catch {
      return {
        defaultRole: 'admin',
        roles: {
          admin: ['*'],
          operator: ['product.read', 'product.write', 'promotion.write'],
          auditor: ['product.read', 'audit.read'],
        },
        users: [],
      }
    }
  }

  async checkRole(req, permission, storeId = '') {
    const config = await this.rbacConfig()
    const token = String(req.headers['x-mw-token'] || '')
    const user = token ? config.users.find(item => item.token === token) : null
    const role = String(user?.role || req.headers['x-mw-role'] || config.defaultRole || 'admin')
    const allowed = Array.isArray(config.roles[role]) ? config.roles[role] : []
    const stores = Array.isArray(user?.stores) ? user.stores.map(String) : []
    const scopedStore = String(storeId || '').trim()
    const storeAllowed = scopedStore === '' || stores.length === 0 || stores.includes('*') || stores.includes(scopedStore)
    return { role, user: user ? user.name : '', allowed: (allowed.includes('*') || allowed.includes(permission)) && storeAllowed, permissions: allowed, stores, storeId: scopedStore, storeAllowed, config }
  }

  async categoryTree() {
    try {
      const raw = JSON.parse((await fsp.readFile(this.categoryTreeFile, 'utf8')).replace(/^\uFEFF/, ''))
      return { version: 1, nodes: Array.isArray(raw?.nodes) ? raw.nodes : [] }
    } catch { return { version: 1, nodes: [] } }
  }

  async productCategoryActionPreflight(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const action = String(input.action || '')
    if (!storeId) throw new UserError('storeId 必填')
    if (!['create', 'rename', 'delete', 'pin', 'set-level', 'sort'].includes(action)) throw new UserError('不支持的类目动作')
    const tree = await this.categoryTree()
    const nodes = Array.isArray(tree.nodes) ? tree.nodes : []
    const byId = new Map(nodes.map(node => [Number(node.id), node]))
    const blockers = []
    let before = null
    let after = null
    const siblingNameExists = (name, parentId, skipId) => nodes.some(node => Number(node.parentId) === Number(parentId) && node.name === name && Number(node.id) !== Number(skipId))
    if (action === 'create') {
      const name = String(input.name || '').trim()
      const parentId = Number(input.parentId) || 0
      if (name === '') blockers.push('类目名不能为空')
      if (parentId !== 0 && !byId.has(parentId)) blockers.push('父类目不存在：' + parentId)
      if (name !== '' && siblingNameExists(name, parentId, 0)) blockers.push('同级已有同名类目：' + name)
      after = { name, parentId }
    } else if (action === 'rename') {
      const id = Number(input.categoryId) || 0
      const node = byId.get(id)
      const name = String(input.name || '').trim()
      if (!node) blockers.push('类目不存在：' + id)
      if (name === '') blockers.push('类目名不能为空')
      if (node && name !== '' && siblingNameExists(name, node.parentId, node.id)) blockers.push('同级已有同名类目：' + name)
      before = node || null
      after = { name }
    } else if (action === 'delete') {
      const id = Number(input.categoryId) || 0
      const node = byId.get(id)
      if (!node) blockers.push('类目不存在：' + id)
      if (nodes.some(child => Number(child.parentId) === id)) blockers.push('类目仍有子类目，不能删除')
      if (input.confirmEmpty !== true) blockers.push('删除类目前必须确认商品数为 0，并传 confirmEmpty=true')
      before = node || null
    } else if (action === 'pin') {
      const id = Number(input.categoryId) || 0
      if (!byId.has(id)) blockers.push('类目不存在：' + id)
      before = byId.get(id) || null
      after = { pinned: Boolean(input.pinned) }
    } else if (action === 'set-level') {
      const id = Number(input.categoryId) || 0
      if (!byId.has(id)) blockers.push('类目不存在：' + id)
      const level = Number(input.level)
      if (![1, 2, 3].includes(level)) blockers.push('level 必须是 1/2/3')
      before = byId.get(id) || null
      after = { level }
    } else {
      const ids = Array.isArray(input.categoryIds) ? input.categoryIds.map(Number).filter(Boolean) : []
      if (ids.length === 0) blockers.push('categoryIds 不能为空')
      for (const id of ids) if (!byId.has(id)) blockers.push('类目不存在：' + id)
      before = ids.map(id => byId.get(id)).filter(Boolean)
      after = { categoryIds: ids }
    }
    return { dryRun: true, storeId, action, feasible: blockers.length === 0, blockers, before, after, treeSize: nodes.length, gates: ['G-CAT-DELETE-ZERO', 'G-CAT-EMPTY-OPERATIONAL', 'G-CAT-ROOT-LIMIT'] }
  }

  async importCategoryTree(nodes) {
    const list = (Array.isArray(nodes) ? nodes : []).slice(0, 5000).map(node => ({
      id: Number(node?.id) || 0,
      name: String(node?.name || '').trim(),
      parentId: Number(node?.parentId) || 0,
    })).filter(node => node.id > 0 && node.name !== '')
    if (list.length === 0) throw new UserError('类目树为空')
    await fsp.writeFile(this.categoryTreeFile, JSON.stringify({ version: 1, nodes: list }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { nodes: list.length }
  }

  async syncPlatformCategoryTree(storeId) {
    await this.ensureProductPage(storeId)
    const response = await this.postStoreProductForm(storeId, '/reuse/sc/product/uniapi/product/listCategoryByParentId', {
      wmPoiId: this.findStore(storeId)?.platformStoreId || '',
      parentId: -1,
    })
    const list = Array.isArray(response.json?.data?.categoryList) ? response.json.data.categoryList : []
    const nodes = list.map(item => ({
      id: Number(item.categoryId) || 0,
      name: String(item.categoryName || '').trim(),
      parentId: Number(item.parentId) || 0,
    })).filter(item => item.id > 0 && item.name !== '')
    if (nodes.length === 0) throw new UserError('平台类目树为空')
    return this.importCategoryTree(nodes)
  }

  async migrationCategoryMap() {
    try {
      const raw = JSON.parse((await fsp.readFile(this.migrationCategoryMapFile, 'utf8')).replace(/^\uFEFF/, ''))
      return raw && typeof raw === 'object' ? raw : {}
    } catch { return {} }
  }

  async saveMigrationCategoryMap(map) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new UserError('类目映射必须是对象')
    const clean = {}
    for (const [storeId, categories] of Object.entries(map)) {
      if (!categories || typeof categories !== 'object' || Array.isArray(categories)) continue
      clean[String(storeId)] = {}
      for (const [name, id] of Object.entries(categories)) {
        const categoryId = Number(id) || 0
        if (categoryId > 0) clean[String(storeId)][String(name)] = categoryId
      }
    }
    await fsp.writeFile(this.migrationCategoryMapFile, JSON.stringify(clean, null, 2), { encoding: 'utf8', mode: 0o600 })
    return clean
  }

  async productMigrationPreview(input = {}) {
    const sourceStoreId = String(input.sourceStoreId || '').trim()
    const targetStoreIds = [...new Set((Array.isArray(input.targetStoreIds) ? input.targetStoreIds : []).map(String).filter(Boolean))].slice(0, 10)
    const spuIds = [...new Set((Array.isArray(input.spuIds) ? input.spuIds : []).map(Number).filter(Boolean))].slice(0, 50)
    if (!sourceStoreId || targetStoreIds.length === 0 || spuIds.length === 0) throw new UserError('sourceStoreId、targetStoreIds、spuIds 必填')
    if (input.testMode === true) {
      const testIds = new Set(['mw-11', 'mw-21'])
      if (!testIds.has(sourceStoreId) || targetStoreIds.some(id => !testIds.has(id))) throw new UserError('测试模式只允许 mw-11 / mw-21')
    }
    const categoryMap = await this.migrationCategoryMap()
    const plans = []
    for (const spuId of spuIds) {
      const source = this.productStore.listSpu(sourceStoreId, spuId)
      if (!source) {
        plans.push({ sourceStoreId, spuId, status: 'blocked', blockers: ['SOURCE_NOT_FOUND'], targets: [] })
        continue
      }
      const targets = targetStoreIds.map(targetStoreId => {
        const blockers = []
        if (targetStoreId === sourceStoreId) blockers.push('SAME_STORE')
        if (!this.findStore(targetStoreId)) blockers.push('TARGET_STORE_NOT_FOUND')
        if (!source.picture) blockers.push('MISSING_IMAGE')
        if (!source.category) blockers.push('MISSING_CATEGORY')
        if (!Array.isArray(source.skus) || source.skus.length === 0) blockers.push('NO_SKUS')
        const targetCategoryId = Number(categoryMap?.[targetStoreId]?.[source.category] || 0)
        if (!targetCategoryId) blockers.push('TARGET_CATEGORY_UNMAPPED')
        return { targetStoreId, targetCategoryId, blockers, status: blockers.length ? 'blocked' : 'ready', action: 'copy' }
      })
      plans.push({
        sourceStoreId,
        sourceStoreName: this.findStore(sourceStoreId)?.name || sourceStoreId,
        spuId,
        name: source.name,
        category: source.category,
        picture: source.picture,
        skuCount: source.skus.length,
        targets,
        status: targets.every(target => target.status === 'ready') ? 'ready' : 'blocked',
      })
    }
    return {
      sourceStoreId,
      targetStoreIds,
      mode: 'copy',
      plans,
      totals: {
        products: plans.length,
        ready: plans.filter(plan => plan.status === 'ready').length,
        blocked: plans.filter(plan => plan.status === 'blocked').length,
        targets: plans.reduce((sum, plan) => sum + plan.targets.length, 0),
      },
      note: '迁移预览只读；真实创建入口已接，测试门店删除接口已接，当前用于 mw-11 / mw-21 受控测试',
    }
  }

  async productMigrationDraft(input = {}) {
    const sourceStoreId = String(input.sourceStoreId || '').trim()
    const sourceSpuId = Number(input.sourceSpuId) || 0
    const targetStoreId = String(input.targetStoreId || '').trim()
    const targetCategoryId = Number(input.targetCategoryId) || 0
    if (!sourceStoreId || !sourceSpuId || !targetStoreId || !targetCategoryId) throw new UserError('sourceStoreId、sourceSpuId、targetStoreId、targetCategoryId 必填')
    if (input.testMode === true && (!['mw-11', 'mw-21'].includes(sourceStoreId) || !['mw-11', 'mw-21'].includes(targetStoreId))) throw new UserError('测试模式只允许 mw-11 / mw-21')
    const source = this.productStore.listSpu(sourceStoreId, sourceSpuId)
    if (!source) throw new UserError('源商品不存在')
    const templates = await this.loadSaveTemplates()
    const templateEntry = Object.values(templates.templates || {}).find(entry => entry && entry.payload && entry.payload.uniProductVo && String(entry.key || '').startsWith(targetStoreId + ':')) || Object.entries(templates.templates || {}).find(([key, entry]) => key.startsWith(targetStoreId + ':') && entry?.payload?.uniProductVo)?.[1]
    if (!templateEntry) throw new UserError('目标店没有保存模板，无法生成创建草稿')
    const payload = JSON.parse(JSON.stringify(templateEntry.payload))
    const vo = payload.uniProductVo || {}
    const firstSku = source.skus?.[0] || {}
    const targetName = String(input.testName || source.name).trim()
    vo.name = targetName
    const pictureUrl = String(source.picture || '').replace(/@[^/]*$/, '')
    vo.basePic = pictureUrl ? [{ productPicInfo: { picUrl: pictureUrl, sequence: 1 }, productPicId: null, productPicExtend: '' }] : []
    vo.category = { categoryId: targetCategoryId }
    vo.spuId = 0
    vo.sellStatus = 0
    vo.minPrice = Number(firstSku.price) || 0
    vo.totalStock = source.skus.reduce((sum, sku) => sum + (Number(sku.stock) || 0), 0)
    vo.tagList = Array.isArray(vo.tagList) ? vo.tagList : []
    vo.skus = (source.skus || []).map(sku => ({
      productSku: {
        skuSpec: { spec: String(sku.spec || ''), saleAttrs: null },
        productSkuPrice: { price: Number(sku.price) || 0, unit: '件' },
        productSkuWeight: { weight: -1, weightUnit: 'g' },
        productSkuStock: { stock: Number(sku.stock) || 0 },
        productSkuUpc: { upc: String(sku.code || ''), markUpcNoRequired: false },
        sellStatus: 0,
        minOrderCount: 1,
        locationCode: '',
        productSkuId: { id: 0, sourceFoodCode: '' },
        availableTime: '{"code":1,"value":"-"}',
        ladderPrice: 0,
        ladderNum: 1,
      },
    }))
    const blockers = []
    if (!source.picture) blockers.push('MISSING_IMAGE')
    if (!source.category) blockers.push('MISSING_CATEGORY')
    if (!source.skus?.length) blockers.push('NO_SKUS')
    return {
      sourceStoreId, sourceSpuId, targetStoreId, targetCategoryId,
      source: { name: source.name, category: source.category, picture: source.picture, skuCount: source.skus?.length || 0 },
      draft: payload,
      blockers,
      ready: blockers.length === 0,
      note: '草稿只用于校验字段与 payload，不发送平台请求',
    }
  }

  async loadMigrationJobs() {
    try {
      const raw = JSON.parse((await fsp.readFile(this.migrationJobsFile, 'utf8')).replace(/^\uFEFF/, ''))
      return Array.isArray(raw?.jobs) ? raw.jobs : []
    } catch { return [] }
  }

  async saveMigrationJobs(jobs) {
    await fsp.writeFile(this.migrationJobsFile, JSON.stringify({ version: 1, jobs: jobs.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async startMigrationBatch(input = {}) {
    if (input.confirm !== true) throw new UserError('批量迁移必须显式 confirm=true')
    const sourceStoreId = String(input.sourceStoreId || '').trim()
    const targetStoreIds = [...new Set((Array.isArray(input.targetStoreIds) ? input.targetStoreIds : []).map(String).filter(Boolean))].slice(0, 2)
    const spuIds = [...new Set((Array.isArray(input.spuIds) ? input.spuIds : []).map(Number).filter(Boolean))].slice(0, 5)
    if (!sourceStoreId || targetStoreIds.length === 0 || spuIds.length === 0) throw new UserError('sourceStoreId、targetStoreIds、spuIds 必填')
    if (input.testMode === true && (!['mw-11', 'mw-21'].includes(sourceStoreId) || targetStoreIds.some(id => !['mw-11', 'mw-21'].includes(id)))) throw new UserError('测试模式只允许 mw-11 / mw-21')
    const targetCategoryIds = input.targetCategoryIds && typeof input.targetCategoryIds === 'object' ? input.targetCategoryIds : {}
    const items = []
    for (const sourceSpuId of spuIds) {
      for (const targetStoreId of targetStoreIds) {
        items.push({ sourceSpuId, targetStoreId, targetCategoryId: Number(targetCategoryIds[targetStoreId] || input.targetCategoryId) || 0, status: 'queued', createdSpuId: 0, skuIds: [], error: '' })
      }
    }
    const job = { id: 'migjob-' + now() + '-' + Math.random().toString(36).slice(2, 6), sourceStoreId, targetStoreIds, spuIds, items, status: 'queued', cleanup: input.cleanup === true, testMode: input.testMode === true, testNamePrefix: String(input.testNamePrefix || 'MWTEST-'), createdAt: now(), startedAt: 0, finishedAt: 0, error: '' }
    const jobs = await this.loadMigrationJobs()
    jobs.unshift(job)
    await this.saveMigrationJobs(jobs)
    setTimeout(() => { this.runMigrationBatch(job.id).catch(() => {}) }, 0)
    return job
  }

  async runMigrationBatch(id) {
    const jobs = await this.loadMigrationJobs()
    const job = jobs.find(item => item.id === id)
    if (!job || !['queued', 'running'].includes(job.status)) return job
    job.status = 'running'
    job.startedAt = now()
    await this.saveMigrationJobs(jobs)
    for (const item of job.items) {
      item.status = 'running'
      await this.saveMigrationJobs(jobs)
      try {
        if (!item.targetCategoryId) throw new UserError('缺少目标类目')
        const draft = await this.productMigrationDraft({ sourceStoreId: job.sourceStoreId, sourceSpuId: item.sourceSpuId, targetStoreId: item.targetStoreId, targetCategoryId: item.targetCategoryId, testMode: job.testMode, testName: job.testNamePrefix + item.sourceSpuId + '-' + Date.now() })
        if (!draft.ready) throw new UserError('阻断：' + draft.blockers.join(','))
        const validation = await this.validateProductPayload(item.targetStoreId, draft.draft)
        if (validation.stage !== 'validated' || Number(validation.pre?.data?.isLegal) !== 1) throw new UserError('预校验失败')
        const saved = await this.saveProductPayload(item.targetStoreId, draft.draft)
        if (!saved || saved.stage !== 'saved') throw new UserError('创建失败')
        item.createdSpuId = Number(saved.save?.data?.productId || 0)
        const detail = await this.readProductDetail(item.targetStoreId, item.createdSpuId)
        const vo = detail?.data?.uniProductVo || {}
        item.skuIds = (vo.skus || []).map(sku => Number(sku?.productSku?.productSkuId?.id || 0)).filter(Boolean)
        item.readback = { name: vo.name || '', skuCount: item.skuIds.length }
        item.status = 'created'
        if (job.cleanup) {
          if (item.skuIds.length === 0) throw new UserError('创建后没有读到 SKU，无法清理')
          const deleted = await this.productDeleteApply({ storeId: item.targetStoreId, skuIds: item.skuIds, confirm: true, testMode: job.testMode })
          if (!deleted.ok) throw new UserError('清理失败')
          item.status = 'created_and_cleaned'
        }
      } catch (error) {
        item.status = 'failed'
        item.error = error instanceof Error ? error.message : String(error)
      }
      await this.saveMigrationJobs(jobs)
    }
    const failed = job.items.filter(item => item.status === 'failed').length
    const done = job.items.filter(item => item.status === 'created' || item.status === 'created_and_cleaned').length
    job.status = failed === 0 ? 'succeeded' : (done > 0 ? 'partial' : 'failed')
    job.finishedAt = now()
    await this.saveMigrationJobs(jobs)
    return job
  }

  async migrationJobStatus(id) {
    const jobs = await this.loadMigrationJobs()
    return jobs.find(item => item.id === id) || null
  }

  async productTagAssociations(storeId, spuIds = []) {
    const ids = [...new Set((Array.isArray(spuIds) ? spuIds : []).map(Number).filter(Boolean))].slice(0, 50)
    const out = []
    for (const spuId of ids) {
      try {
        const detail = await this.readProductDetail(storeId, spuId)
        const vo = detail?.data?.uniProductVo || {}
        const tags = Array.isArray(vo.tagList) ? vo.tagList.map(item => ({
          id: Number(item?.tag?.tagId?.id || item?.tagId?.id || item?.id || 0),
          name: String(item?.tag?.name || item?.name || ''),
        })).filter(item => item.id) : []
        out.push({ spuId, tags, categoryId: Number(vo.category?.categoryId || vo.categoryId || 0), categoryName: String(vo.category?.categoryName || vo.categoryName || '') })
      } catch (error) {
        out.push({ spuId, error: error instanceof Error ? error.message : String(error), tags: [], categoryId: 0, categoryName: '' })
      }
    }
    return { storeId, associations: out }
  }

  async productTagDryRun(input = {}) {
    const storeId = String(input.storeId || '').trim()
    await this.ensureProductPage(storeId)
    const tagName = String(input.tagName || '').trim()
    const mode = input.mode === 'remove' ? 'remove' : 'add'
    if (!storeId || !tagName) throw new UserError('storeId 和 tagName 必填')
    const items = (Array.isArray(input.items) ? input.items : []).slice(0, 50)
    if (items.length === 0) throw new UserError('至少选择一个 SKU')
    let writable = true
    let writeBlocker = ''
    try {
      this.assertTestStore(storeId)
    } catch (error) {
      writable = false
      writeBlocker = error instanceof Error ? error.message : String(error)
    }
    const approvals = await this.loadProductApprovals()
    const prepared = []
    for (const item of items) {
      const store = this.findStore(String(item.storeId || storeId))
      const skuId = Number(item.skuId) || 0
      const sku = await this.productSkuState(storeId, skuId)
      if (!store || !sku) { prepared.push({ storeId, skuId, status: 'blocked', blocker: !store ? '门店不存在' : '快照中没有该 SKU' }); continue }
      const detail = await this.inspectProductTags(storeId, sku.spuId)
      const names = (detail.tags || []).map(tag => tag.name)
      const present = names.includes(tagName)
      const blocked = mode === 'add' ? present : !present
      prepared.push({ storeId, storeName: store.name, skuId, spuId: sku.spuId, name: sku.name, beforeTags: names, present, status: blocked ? 'blocked' : 'pending', blocker: blocked ? (mode === 'add' ? '已存在该标签' : '不存在该标签') : '' })
    }
    const approval = { id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'tag-write', status: 'pending', storeId, tagName, mode, writable, writeBlocker, items: prepared, createdAt: now(), expiresAt: now() + 10 * 60000, requestedBy: String(input.requestedBy || 'agent'), matrix: null }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval, writable, writeBlocker, totals: { items: prepared.length, blocked: prepared.filter(item => item.status === 'blocked').length } }
  }

  async approveProductTagWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '标签写入必须显式 confirm=true')
    await this.assertWritesAllowed()
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'tag-write') throw new UserError('标签审批不存在')
    if (approval.status !== 'pending') throw new UserError('标签审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('标签审批已过期')
    await this.assertTestStore(approval.storeId)
    await this.ensureProductPage(approval.storeId)
    const session = this.sessionFor(approval.storeId)
    if (session.state !== 'running') throw new UserError('门店未运行')
    const writable = approval.items.filter(item => item.status !== 'blocked')
    const matrix = []
    for (const item of approval.items) {
      if (item.status === 'blocked') { matrix.push({ ...item, status: 'skipped' }); continue }
      try {
        const result = await this.batchProductWrite('tag', approval.tagName, [{ storeId: item.storeId, skuId: item.skuId, spuId: item.spuId }], { mode: approval.mode })
        const detail = await this.inspectProductTags(item.storeId, item.spuId)
        const names = (detail.tags || []).map(tag => tag.name)
        const verified = approval.mode === 'add' ? names.includes(approval.tagName) : !names.includes(approval.tagName)
        matrix.push({ ...item, status: verified ? 'verified' : 'verification_failed', writeResult: result, afterTags: names, error: verified ? '' : '标签读回不一致' })
      } catch (error) {
        matrix.push({ ...item, status: 'failed', error: error instanceof Error ? error.message : String(error) })
      }
    }
    approval.matrix = matrix
    try {
      const tag = this.productStore.listTags(approval.storeId).find(item => item.name === approval.tagName)
      if (tag) {
        for (const item of matrix) {
          if (item.status !== 'verified') continue
          if (approval.mode === 'add') this.productStore.upsertTagLink(approval.storeId, item.spuId, item.skuId, tag.id)
          else this.productStore.removeTagLink(approval.storeId, item.spuId, item.skuId, tag.id)
        }
      }
    } catch {}
    approval.approvedAt = now()
    approval.status = matrix.every(item => ['verified', 'skipped'].includes(item.status)) ? 'approved' : matrix.some(item => item.status === 'verified') ? 'partial' : 'failed'
    try {
      this.actionLedger.record({
        platform: 'meituan',
        actionId: 'product.tag.write',
        target: { storeId: approval.storeId, items: matrix.map(item => ({ skuId: item.skuId, spuId: item.spuId })) },
        before: { tags: matrix.map(item => ({ skuId: item.skuId, tags: item.beforeTags || [] })) },
        after: { tags: matrix.map(item => ({ skuId: item.skuId, tags: item.afterTags || [] })) },
        inverse: { action: 'product.tag.write', mode: approval.mode === 'add' ? 'remove' : 'add', tagName: approval.tagName },
        verifyPrimary: 'product.tags.read',
        verdict: approval.status,
        evidence: { approvalId: approval.id, matrix },
        changeId: approval.changeId || '',
      })
    } catch {}
    await this.saveProductApprovals(approvals)
    return { approval, matrix, totals: { total: matrix.length, verified: matrix.filter(item => item.status === 'verified').length, skipped: matrix.filter(item => item.status === 'skipped').length, failed: matrix.filter(item => item.status === 'failed' || item.status === 'verification_failed').length } }
  }

  async productAttributeDryRun(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const spuId = Number(input.spuId) || 0
    const patches = (Array.isArray(input.attributes) ? input.attributes : []).slice(0, 20)
    if (!storeId || !spuId) throw new UserError('storeId 和 spuId 必填')
    if (patches.length === 0) throw new UserError('至少选择一个属性')
    await this.ensureProductPage(storeId)
    const current = await this.inspectProductTags(storeId, spuId)
    const byName = new Map((current.attributes || []).map(attr => [attr.name, attr]))
    const after = []
    for (const patch of patches) {
      const attr = byName.get(String(patch.name || ''))
      if (!attr) throw new UserError('商品不支持属性：' + patch.name)
      const values = Array.isArray(patch.valueNames) ? patch.valueNames.map(String).filter(Boolean) : [String(patch.value || '')].filter(Boolean)
      if (values.length === 0) throw new UserError('属性值不能为空：' + patch.name)
      after.push({ name: patch.name, before: attr.values || [], after: [...new Set(values)] })
    }
    const approvals = await this.loadProductApprovals()
    const approval = { id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'attribute-write', status: 'pending', storeId, spuId, attributes: after, createdAt: now(), expiresAt: now() + 10 * 60000, requestedBy: String(input.requestedBy || 'agent') }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval, before: current.attributes, after }
  }

  async approveProductAttributeWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '属性写入必须显式 confirm=true')
    await this.assertWritesAllowed()
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'attribute-write') throw new UserError('属性审批不存在')
    if (approval.status !== 'pending') throw new UserError('属性审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('属性审批已过期')
    await this.assertTestStore(approval.storeId)
    await this.ensureProductPage(approval.storeId)
    const session = this.sessionFor(approval.storeId)
    if (session.state !== 'running') throw new UserError('门店未运行')
    const patches = approval.attributes.map(item => ({ name: item.name, valueNames: item.after }))
    try {
      const result = await this.updateProductAttributes(approval.storeId, approval.spuId, patches)
      const current = await this.inspectProductTags(approval.storeId, approval.spuId)
      const actual = new Map((current.attributes || []).map(attr => [attr.name, attr.values || []]))
      const valuesMatch = approval.attributes.every(item => {
        const values = [...new Set(actual.get(item.name) || [])].sort()
        return JSON.stringify(values) === JSON.stringify([...new Set(item.after)].sort())
      })
      const writeOk = result?.stage === 'saved' && Number(result?.save?.save?.code || 0) === 0
      const verified = writeOk && valuesMatch
      approval.status = verified ? 'approved' : (writeOk ? 'verification_failed' : 'failed')
      approval.writeResult = result
      approval.readback = current.attributes
      approval.verified = verified
      if (!writeOk) approval.error = result?.save?.save?.message || result?.stage || '属性保存失败'
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof Error ? error.message : String(error)
    }
    approval.approvedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval, verified: approval.verified === true }
  }

  async productRawDetail(storeId, spuId) {
    await this.ensureProductPage(storeId)
    return this.readProductDetail(storeId, Number(spuId) || 0)
  }

  async loadSaveTemplates() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productSaveTemplateFile, 'utf8'))
      if (raw?.version === 2 && raw.templates && typeof raw.templates === 'object') return raw
      const templates = {}
      for (const [key, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
        if (value && typeof value === 'object' && value.payload) templates[key] = value
        else templates[key] = { payload: value, savedAt: now(), usedAt: 0 }
      }
      return { version: 2, templates }
    } catch { return { version: 2, templates: {} } }
  }

  async writeSaveTemplates(all) {
    await fsp.writeFile(this.productSaveTemplateFile, JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async saveSaveTemplate(storeId, spuId, payload) {
    const all = await this.loadSaveTemplates()
    all.templates[storeId + ':' + spuId] = { payload, savedAt: now(), usedAt: 0 }
    await this.writeSaveTemplates(all)
    return { storeId, spuId, saved: true }
  }

  async getSaveTemplate(storeId, spuId) {
    const all = await this.loadSaveTemplates()
    const entry = all.templates[storeId + ':' + spuId]
    if (!entry) return null
    entry.usedAt = now()
    await this.writeSaveTemplates(all).catch(() => {})
    return entry.payload || entry
  }

  async listSaveTemplates() {
    const all = await this.loadSaveTemplates()
    return Object.entries(all.templates).map(([key, entry]) => ({ key, savedAt: entry.savedAt || 0, usedAt: entry.usedAt || 0, bytes: JSON.stringify(entry.payload || {}).length })).sort((a, b) => b.savedAt - a.savedAt)
  }

  async getProductSavePayload(storeId, spuId) {    const template = await this.getSaveTemplate(storeId, spuId)
    const templateSpuId = Number(template?.uniProductVo?.spuId || template?.uniProductVo?.productId || 0)
    if (template?.uniProductVo && (templateSpuId === 0 || templateSpuId === Number(spuId))) return template
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    delete vo.tagList
    if (!vo.category || !Number(vo.category.categoryId || 0)) {
      const categoryId = Number(vo.categoryId || 0)
      if (!categoryId) throw new UserError('商品详情缺少类目，不能构造保存 payload')
      vo.category = { categoryId, categoryName: String(vo.categoryName || ''), categoryIdPath: String(vo.categoryIdPath || '') }
    }
    return { uniProductVo: vo, itemProductType: 1, bizEntrance: 'pc-poi-unisave', extendInfo: { applyRecordIds: [] } }
  }

  async freshProductSavePayload(storeId, spuId) {
    await this.ensureProductPage(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const copy = JSON.parse(JSON.stringify(vo))
    if (!copy.category || !Number(copy.category.categoryId || 0)) {
      const categoryId = Number(copy.categoryId || 0)
      if (!categoryId) throw new UserError('商品详情缺少类目，不能构造保存 payload')
      copy.category = { categoryId, categoryName: String(copy.categoryName || ''), categoryIdPath: String(copy.categoryIdPath || '') }
    }
    copy.categoryId = Number(copy.category.categoryId || 0)
    copy.categoryName = String(copy.category.categoryName || '')
    copy.categoryIdPath = String(copy.category.categoryIdPath || '')
    return { uniProductVo: copy, itemProductType: 1, bizEntrance: 'pc-poi-unisave', extendInfo: { applyRecordIds: [] } }
  }

  async pruneSaveTemplates(maxAgeDays = 30) {
    const all = await this.loadSaveTemplates()
    const cutoff = now() - Math.max(1, Math.min(365, Number(maxAgeDays) || 30)) * 86400000
    let removed = 0
    for (const [key, entry] of Object.entries(all.templates)) {
      if ((entry.savedAt || 0) > 0 && entry.savedAt < cutoff) { delete all.templates[key]; removed += 1 }
    }
    await this.writeSaveTemplates(all)
    return { removed, remaining: Object.keys(all.templates).length }
  }

  async captureSaveTemplate(storeId, spuId) {    this.assertTestStore(storeId)
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('门店未运行')
    await this.ensureProductPage(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const productName = String(vo.name || '').slice(0, 30)
    await new Promise(resolve => setTimeout(resolve, 2500))
    const menuScript = `(() => {
      const nodes = Array.from(document.querySelectorAll('*')).filter(el => el.children.length === 0);
      const target = nodes.find(el => String(el.textContent || '').trim() === '商品列表') || nodes.find(el => String(el.textContent || '').trim() === '商品管理');
      if (target) target.click();
      return Boolean(target);
    })()`
    await session.cdp.send('Runtime.evaluate', { expression: menuScript, returnByValue: true, timeout: 30000 })
    await new Promise(resolve => setTimeout(resolve, 5000))
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const ready = await session.cdp.send('Runtime.evaluate', { expression: `(() => {
        for (const frame of Array.from(document.querySelectorAll('iframe'))) {
          try {
            const text = String(frame.contentDocument?.body?.innerText || '');
            if (text.includes('商品信息') && !text.includes('正在加载商品信息')) return true;
          } catch {}
        }
        return false;
      })()`, returnByValue: true, timeout: 10000 })
      if (ready?.result?.value) break
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    const searchScript = `(() => {
      const query = ${JSON.stringify(String(vo.name || productName).slice(0, 30))};
      const docs = [];
      for (const frame of Array.from(document.querySelectorAll('iframe'))) { try { if (frame.contentDocument) docs.push(frame.contentDocument) } catch {} }
      docs.push(document);
      for (const doc of docs) {
        const input = Array.from(doc.querySelectorAll('input')).find(el => {
          const placeholder = String(el.getAttribute('placeholder') || '');
          return placeholder.includes('商品名称') && (placeholder.includes('条码') || placeholder.includes('货号'));
        }) || Array.from(doc.querySelectorAll('input')).find(el => String(el.getAttribute('placeholder') || '').includes('商品名称'));
        if (!input) continue;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, query);
        const inputPropsKey = Object.keys(input).find(key => key.startsWith('__reactProps$'));
        const inputProps = inputPropsKey ? input[inputPropsKey] : null;
        if (inputProps && typeof inputProps.onChange === 'function') {
          inputProps.onChange({ target: { value: query }, currentTarget: input, nativeEvent: { type: 'input' } });
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return { searched: true, query };
      }
      return { searched: false };
    })()`
    const searchResult = await session.cdp.send('Runtime.evaluate', { expression: searchScript, returnByValue: true, timeout: 30000 })
    if (!searchResult?.result?.value?.searched) throw new UserError('没有找到商品名称搜索框')
    await new Promise(resolve => setTimeout(resolve, 600))
    const clickQueryScript = `(() => {
      const docs = [];
      for (const frame of Array.from(document.querySelectorAll('iframe'))) { try { if (frame.contentDocument) docs.push(frame.contentDocument) } catch {} }
      docs.push(document);
      for (const doc of docs) {
        const button = Array.from(doc.querySelectorAll('button')).find(el => String(el.textContent || '').trim() === '查询');
        if (!button) continue;
        const key = Object.keys(button).find(name => name.startsWith('__reactProps$'));
        const props = key ? button[key] : null;
        if (props && typeof props.onClick === 'function') props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button, nativeEvent: { type: 'click' } });
        else button.click();
        return true;
      }
      return false;
    })()`
    await session.cdp.send('Runtime.evaluate', { expression: clickQueryScript, returnByValue: true, timeout: 30000 })
    await new Promise(resolve => setTimeout(resolve, 2500))
    if (!searchResult?.result?.value?.searched) throw new UserError('没有找到商品名称搜索框')
    const clickEdit = `(() => {
      const name = ${JSON.stringify(productName)};
      const docs = [document];
      for (const frame of Array.from(document.querySelectorAll('iframe'))) { try { if (frame.contentDocument) docs.push(frame.contentDocument) } catch {} }
      for (const doc of docs) {
        const rows = Array.from(doc.querySelectorAll('tr, [class*="roo-tableNew-row"]'));
        for (const row of rows) {
          const text = String(row.innerText || '').trim();
          if (!text.startsWith(name)) continue;
          if (text.length > name.length && !/^[\\s\\n]/.test(text.slice(name.length))) continue;
          const button = Array.from(row.querySelectorAll('button, [role="button"], a')).find(el => String(el.textContent || '').trim() === '编辑');
          if (!button) continue;
          const key = Object.keys(button).find(name => name.startsWith('__reactProps$'));
          const props = key ? button[key] : null;
          if (props && typeof props.onClick === 'function') props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button, nativeEvent: { type: 'click' } });
          else button.click();
          return true;
        }
      }
      return false;
    })()`
    let opened = false
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const result = await session.cdp.send('Runtime.evaluate', { expression: clickEdit, returnByValue: true, timeout: 30000 })
      opened = Boolean(result?.result?.value)
      if (opened) break
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    if (!opened) throw new UserError('没有找到商品编辑入口：' + productName)
    await new Promise(resolve => setTimeout(resolve, 5000))
    const captured = []
    const off = session.cdp.on('Network.requestWillBeSent', params => {
      const request = params?.request || {}
      if (String(request.url || '').includes('uniSaveOrUpdate') && request.method === 'POST' && request.postData) captured.push(request.postData)
    })
    try {
      const clickSave = `(() => {
        const docs = [document];
        for (const frame of Array.from(document.querySelectorAll('iframe'))) { try { if (frame.contentDocument) docs.push(frame.contentDocument) } catch {} }
        for (const doc of docs) {
          const button = Array.from(doc.querySelectorAll('button,[role="button"],a,div')).find(el => String(el.textContent || '').trim() === '保存商品');
          if (!button) continue;
          const key = Object.keys(button).find(name => name.startsWith('__reactProps$'));
          const props = key ? button[key] : null;
          if (props && typeof props.onClick === 'function') props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button, nativeEvent: { type: 'click' } });
          else button.click();
          return true;
        }
        return false;
      })()`
      let clicked = false
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const result = await session.cdp.send('Runtime.evaluate', { expression: clickSave, returnByValue: true, timeout: 30000 })
        clicked = Boolean(result?.result?.value)
        if (clicked) break
        await new Promise(resolve => setTimeout(resolve, 1000))
      }
      if (!clicked) throw new UserError('没有找到保存商品按钮')
      for (let attempt = 0; attempt < 20 && captured.length === 0; attempt += 1) await new Promise(resolve => setTimeout(resolve, 500))
    } finally {
      off()
    }
    if (captured.length === 0) throw new UserError('没有捕获到 uniSaveOrUpdate 请求')
    const payload = JSON.parse(captured[0])
    const capturedSpuId = Number(payload?.uniProductVo?.spuId || payload?.uniProductVo?.productId || payload?.spuId || 0)
    if (capturedSpuId > 0 && capturedSpuId !== Number(spuId)) {
      throw new UserError('捕获到的商品与目标不一致（目标 ' + spuId + '，实际 ' + capturedSpuId + '），未保存模板')
    }
    await this.saveSaveTemplate(storeId, spuId, payload)
    return { storeId, spuId, productName, captured: captured.length, payloadBytes: captured[0].length }
  }

  async loadTemplateJobs() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productTemplateJobsFile, 'utf8'))
      return Array.isArray(raw?.jobs) ? raw.jobs : []
    } catch { return [] }
  }

  async saveTemplateJobs(jobs) {
    await fsp.writeFile(this.productTemplateJobsFile, JSON.stringify({ version: 1, jobs: (jobs || []).slice(0, 50) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async startTemplateCaptureJob(storeId, spuId) {
    this.assertTestStore(storeId)
    if (!spuId) throw new UserError('spuId 必填')
    const jobs = await this.loadTemplateJobs()
    const job = { id: 'ptj-' + now() + '-' + Math.random().toString(36).slice(2, 6), storeId, spuId, status: 'queued', createdAt: now(), startedAt: 0, finishedAt: 0, result: null, error: '' }
    jobs.unshift(job)
    await this.saveTemplateJobs(jobs)
    setTimeout(() => { this.runTemplateCaptureJob(job.id).catch(() => {}) }, 0)
    return job
  }

  async runTemplateCaptureJob(id) {
    const jobs = await this.loadTemplateJobs()
    const job = jobs.find(item => item.id === id)
    if (!job || job.status !== 'queued') return job
    job.status = 'running'
    job.startedAt = now()
    await this.saveTemplateJobs(jobs)
    try {
      job.result = await this.captureSaveTemplate(job.storeId, job.spuId)
      job.status = 'succeeded'
    } catch (error) {
      job.status = 'failed'
      job.error = error instanceof Error ? error.message : String(error)
    }
    job.finishedAt = now()
    await this.saveTemplateJobs(jobs)
    return job
  }

  async templateCaptureJobStatus(id) {
    return (await this.loadTemplateJobs()).find(item => item.id === id) || null
  }

  async saveProductPayload(storeId, payload) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const json = JSON.stringify(payload)
    const expression = `(async () => {
      if (!window.H5guard || !window.H5guard.sign) return { stage: 'sign-missing' };
      const jsonStr = ${JSON.stringify(json)};
      const preSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniPreValidate', data: jsonStr });
      const preRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniPreValidate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, preSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const pre = await preRes.json().catch(() => null);
      if (!pre || pre.code !== 0) return { stage: 'preValidate', pre };
      const saveSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniSaveOrUpdate', data: jsonStr });
      const saveRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniSaveOrUpdate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, saveSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const save = await saveRes.json().catch(() => null);
      return { stage: save && save.code === 0 ? 'saved' : 'save', pre, save };
    })()`
    const result = await withTimeout(session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 }), 70000, '保存商品')
    return result && result.result ? result.result.value : null
  }

  async validateProductPayload(storeId, payload) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const json = JSON.stringify(payload)
    const expression = `(async () => {
      if (!window.H5guard || !window.H5guard.sign) return { stage: 'sign-missing' };
      const jsonStr = ${JSON.stringify(json)};
      const preSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniPreValidate', data: jsonStr });
      const preRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniPreValidate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, preSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const pre = await preRes.json().catch(() => null);
      return { stage: pre && pre.code === 0 ? 'validated' : 'preValidate', pre, status: preRes.status };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
    return result && result.result ? result.result.value : null
  }

  async accountCopyScan(input = {}) {
    const sourceStoreId = String(input.sourceStoreId || 'mw-18').trim()
    const targetStoreId = String(input.targetStoreId || 'mw-11').trim()
    const sourceStore = this.findStore(sourceStoreId)
    const targetStore = this.findStore(targetStoreId)
    if (!sourceStore || !targetStore) throw new UserError('源门店或目标门店不存在')
    const tree = await this.categoryTree()
    const categoryByName = new Map((tree.nodes || []).map((node) => [String(node.name || '').trim(), Number(node.id) || 0]))
    const sourceRows = this.productStore.listSkus({ storeId: sourceStoreId, limit: 5000 }) || []
    const targetRows = this.productStore.listSkus({ storeId: targetStoreId, limit: 5000 }) || []
    const norm = (value) => String(value || '').replace(/^母亲节花束/, '').replace(/[【】\[\]（）()\s\-_.·]/g, '').toLowerCase()
    const targetNames = new Set(targetRows.map((row) => norm(row.name)))
    const targetCodes = new Set(targetRows.map((row) => String(row.code || '')).filter(Boolean))
    const targetPictures = new Set(targetRows.map((row) => String(row.picture || '').replace(/@[^/]*$/, '')).filter(Boolean))
    const sourceSpus = new Map()
    for (const row of sourceRows) {
      if (!sourceSpus.has(row.spuId)) sourceSpus.set(row.spuId, { spuId: row.spuId, name: row.name, category: row.category, picture: row.picture, skus: [] })
      sourceSpus.get(row.spuId).skus.push(row)
    }
    const copyJobs = await this.loadAccountCopyJobs()
    const copiedBySource = new Map()
    const blockedBySource = new Map()
    for (const job of copyJobs) {
      if (String(job.targetStoreId) !== targetStoreId) continue
      for (const item of job.items || []) {
        if (['created', 'created_recovered'].includes(item.status) && Number(item.createdSpuId) > 0) {
          copiedBySource.set(Number(item.spuId), { createdSpuId: Number(item.createdSpuId), recovered: item.status === 'created_recovered' })
        }
        if (item.status === 'blocked' && item.error) blockedBySource.set(Number(item.spuId), String(item.error))
      }
    }
    const items = []
    for (const spu of sourceSpus.values()) {
      const targetCategoryId = Number(categoryByName.get(String(spu.category || '').trim())) || 0
      const blockers = []
      if (!spu.picture) blockers.push('MISSING_IMAGE')
      if (!spu.category) blockers.push('MISSING_CATEGORY')
      if (!spu.skus.length) blockers.push('NO_SKUS')
      if (!targetCategoryId) blockers.push('TARGET_CATEGORY_UNMAPPED')
      const nameDup = targetNames.has(norm(spu.name))
      const codeDup = spu.skus.some((sku) => sku.code && targetCodes.has(String(sku.code)))
      const picDup = spu.picture && targetPictures.has(String(spu.picture).replace(/@[^/]*$/, ''))
      const duplicateReason = [nameDup ? 'NAME' : '', codeDup ? 'SKU_CODE' : '', picDup ? 'PICTURE' : ''].filter(Boolean)
      if (duplicateReason.length === 0 && copiedBySource.has(Number(spu.spuId))) {
        const copied = copiedBySource.get(Number(spu.spuId))
        if (copied.recovered) duplicateReason.push('COPY_LEDGER_RECOVERED')
        else {
          let stillExists = false
          try {
            const detail = await this.readProductDetail(targetStoreId, copied.createdSpuId)
            stillExists = Boolean(detail?.data?.uniProductVo)
          } catch { stillExists = false }
          if (stillExists) duplicateReason.push('COPY_LEDGER')
        }
      }
      const knownBlocked = blockedBySource.get(Number(spu.spuId)) || ''
      if (blockers.length === 0 && knownBlocked && duplicateReason.length === 0) blockers.push('KNOWN_BLOCKED')
      items.push({
        spuId: spu.spuId,
        name: spu.name,
        category: spu.category,
        targetCategoryId,
        picture: spu.picture,
        skuCount: spu.skus.length,
        status: blockers.length ? 'blocked' : (duplicateReason.length ? 'duplicate' : 'ready'),
        duplicateReason,
        blockers,
        validationError: blockers.length ? knownBlocked : '',
      })
    }
    const totals = {
      sourceSpus: items.length,
      targetSpus: new Set(targetRows.map((row) => row.spuId)).size,
      ready: items.filter((item) => item.status === 'ready').length,
      duplicate: items.filter((item) => item.status === 'duplicate').length,
      blocked: items.filter((item) => item.status === 'blocked').length,
    }
    const limit = Math.max(1, Math.min(5000, Number(input.limit) || 100))
    return {
      sourceStoreId,
      targetStoreId,
      sourceStoreName: sourceStore.name,
      targetStoreName: targetStore.name,
      categoryCount: categoryByName.size,
      totals,
      readySpuIds: items.filter((item) => item.status === 'ready').map((item) => item.spuId),
      items: items.slice(0, limit),
      note: '只读扫描；ready 才可进入复制草稿，duplicate 默认跳过，blocked 需先补类目/图片/SKU',
    }
  }

  async accountCopyDraft(input = {}) {
    const sourceStoreId = String(input.sourceStoreId || 'mw-18').trim()
    const targetStoreId = String(input.targetStoreId || 'mw-11').trim()
    const sourceSpuId = Number(input.sourceSpuId) || 0
    const targetCategoryId = Number(input.targetCategoryId) || 0
    if (!sourceSpuId || !targetCategoryId) throw new UserError('sourceSpuId、targetCategoryId 必填')
    const source = await this.readProductDetail(sourceStoreId, sourceSpuId)
    const sourceVo = source?.data?.uniProductVo || source?.json?.data?.uniProductVo || null
    if (!sourceVo) throw new UserError('源商品详情缺少 uniProductVo')
    const targetRows = this.productStore.listSkus({ storeId: targetStoreId, limit: 5000 }) || []
    const targetBaseSpuId = Number(input.targetBaseSpuId) || Number(targetRows[0]?.spuId || 0)
    if (!targetBaseSpuId) throw new UserError('目标店没有可复用商品结构')
    const target = await this.readProductDetail(targetStoreId, targetBaseSpuId)
    const baseVo = target?.data?.uniProductVo || target?.json?.data?.uniProductVo || null
    if (!baseVo) throw new UserError('目标店商品详情缺少 uniProductVo')
    const vo = JSON.parse(JSON.stringify(baseVo))
    const sourcePictures = (Array.isArray(sourceVo.basePic) ? sourceVo.basePic : []).map((item, index) => {
      const raw = item?.productPicInfo?.picUrl || item?.picUrl || ''
      const url = String(raw).replace(/@[^/]*$/, '')
      return url ? { productPicInfo: { picUrl: url, sequence: index + 1 }, productPicId: null, productPicExtend: '' } : null
    }).filter(Boolean)
    const sourceSkus = Array.isArray(sourceVo.skus) ? sourceVo.skus : []
    const skus = sourceSkus.map((item) => {
      const sku = item?.productSku || item || {}
      const price = Number(sku?.productSkuPrice?.price ?? sku?.price ?? 0) || 0
      const stock = Number(sku?.productSkuStock?.stock ?? sku?.stock ?? 0) || 0
      const spec = String(sku?.skuSpec?.spec ?? sku?.spec ?? '')
      const upc = String(sku?.productSkuUpc?.upc ?? sku?.code ?? '')
      return {
        productSku: {
          skuSpec: { spec, saleAttrs: null },
          productSkuPrice: { price, unit: '份' },
          productSkuWeight: { weight: -1, weightUnit: '克(g)' },
          productSkuStock: { stock },
          productSkuUpc: { upc, markUpcNoRequired: false },
          sellStatus: 0,
          minOrderCount: 1,
          locationCode: '',
          productSkuId: { id: 0, sourceFoodCode: '' },
          availableTime: '{"code":1,"value":"-"}',
          ladderPrice: 0,
          ladderNum: 1,
        },
      }
    })
    vo.spuId = 0
    vo.name = String(input.nameOverride || sourceVo.name || '').trim()
    vo.basePic = sourcePictures
    vo.category = { categoryId: targetCategoryId }
    vo.categoryAttr = JSON.parse(JSON.stringify(sourceVo.categoryAttr || []))
    const sourceTagNames = (Array.isArray(sourceVo.tagList) ? sourceVo.tagList : []).map((item) => String(item?.tag?.name || item?.name || '').trim()).filter(Boolean)
    const targetTags = this.productStore.listTags(targetStoreId) || []
    const mappedTags = sourceTagNames.map((name) => targetTags.find((tag) => String(tag.name || '').trim() === name)).filter(Boolean)
    const fallbackTags = Array.isArray(baseVo.tagList) ? JSON.parse(JSON.stringify(baseVo.tagList)) : []
    vo.tagList = mappedTags.length > 0
      ? mappedTags.map((tag) => ({ tag: { tagId: { id: Number(tag.id) || 0 }, name: String(tag.name || '') } }))
      : fallbackTags
    vo.skus = skus
    vo.sellStatus = 0
    vo.minPrice = skus.reduce((min, item) => Math.min(min, Number(item.productSku.productSkuPrice.price) || 0), Number.POSITIVE_INFINITY)
    if (!Number.isFinite(vo.minPrice)) vo.minPrice = 0
    vo.totalStock = skus.reduce((sum, item) => sum + (Number(item.productSku.productSkuStock.stock) || 0), 0)
    const blockers = []
    if (!vo.name) blockers.push('MISSING_NAME')
    if (sourcePictures.length === 0) blockers.push('MISSING_IMAGE')
    if (skus.length === 0) blockers.push('NO_SKUS')
    if (mappedTags.length === 0 && input.allowTagFallback !== true) blockers.push('TAG_MAPPING_MISSING')
    return {
      sourceStoreId,
      targetStoreId,
      sourceSpuId,
      targetBaseSpuId,
      targetCategoryId,
      source: { name: sourceVo.name || '', pictureCount: sourcePictures.length, skuCount: skus.length },
      renamed: Boolean(input.nameOverride && String(input.nameOverride).trim() !== String(sourceVo.name || '').trim()),
      tagMapping: { sourceTags: sourceTagNames, mappedTags: mappedTags.map((tag) => ({ id: tag.id, name: tag.name })), fallback: mappedTags.length === 0, count: mappedTags.length },
      draft: { uniProductVo: vo },
      blockers,
      ready: blockers.length === 0,
      note: '草稿从源商品复制名称/图片/类目属性/SKU；目标店只提供合法结构；不发送保存请求',
    }
  }

  async accountCopyValidate(input = {}) {
    const draftResult = await this.accountCopyDraft(input)
    if (!draftResult.ready) return { ...draftResult, validation: null }
    const validation = await this.validateProductPayload(draftResult.targetStoreId, draftResult.draft)
    return { ...draftResult, validation }
  }

  async loadAccountCopyJobs() {
    try {
      const raw = JSON.parse((await fsp.readFile(this.accountCopyJobsFile, 'utf8')).replace(/^\uFEFF/, ''))
      return Array.isArray(raw?.jobs) ? raw.jobs : []
    } catch { return [] }
  }

  async saveAccountCopyJobs(jobs) {
    await fsp.writeFile(this.accountCopyJobsFile, JSON.stringify({ version: 1, jobs: jobs.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async startAccountCopy(input = {}) {
    if (input.confirm !== true) throw new UserError('账户商品复制必须显式 confirm=true')
    const sourceStoreId = String(input.sourceStoreId || 'mw-18').trim()
    const targetStoreId = String(input.targetStoreId || 'mw-11').trim()
    if (!['mw-11', 'mw-21'].includes(targetStoreId)) throw new UserError('复制目标只允许测试门店 mw-11 / mw-21')
    await this.assertWritesAllowed()
    await this.syncStoreProducts(targetStoreId)
    const scan = await this.accountCopyScan({ sourceStoreId, targetStoreId, limit: 5000 })
    const requested = Array.isArray(input.spuIds) ? input.spuIds.map(Number).filter(Boolean) : scan.readySpuIds
    const nameOverrides = input.nameOverrides && typeof input.nameOverrides === 'object' && !Array.isArray(input.nameOverrides) ? input.nameOverrides : {}
    const overrideIds = new Set(Object.keys(nameOverrides).map(Number).filter(Boolean))
    const readyIds = new Set(scan.items.filter((item) => item.status === 'ready').map((item) => Number(item.spuId)))
    const unavailable = requested.filter((spuId) => !readyIds.has(Number(spuId)) && !overrideIds.has(Number(spuId)))
    if (unavailable.length > 0) throw new UserError('包含不可复制项（重复或阻断）：' + unavailable.join(','))
    const selected = [...new Set(requested)].slice(0, Math.max(1, Math.min(100, Number(input.maxItems) || 5)))
    const items = selected.map((spuId) => {
      const found = scan.items.find((item) => Number(item.spuId) === Number(spuId))
      return { spuId, targetCategoryId: Number(found?.targetCategoryId) || 0, nameOverride: String(nameOverrides[spuId] || '').trim(), status: 'queued', createdSpuId: 0, skuIds: [], error: '' }
    })
    if (items.length === 0) throw new UserError('没有可复制的 ready 商品')
    const job = { id: 'copyjob-' + now() + '-' + Math.random().toString(36).slice(2, 6), sourceStoreId, targetStoreId, items, status: 'queued', createdAt: now(), startedAt: 0, finishedAt: 0, error: '' }
    const jobs = await this.loadAccountCopyJobs()
    jobs.unshift(job)
    await this.saveAccountCopyJobs(jobs)
    setTimeout(() => { this.runAccountCopyJob(job.id).catch(() => {}) }, 0)
    return job
  }

  async runAccountCopyJob(id) {
    const jobs = await this.loadAccountCopyJobs()
    const job = jobs.find((item) => item.id === id)
    if (!job || !['queued', 'running'].includes(job.status)) return job
    job.status = 'running'
    job.startedAt = now()
    await this.saveAccountCopyJobs(jobs)
    for (const item of job.items) {
      if (!['queued', 'failed', 'verification_failed'].includes(item.status)) continue
      item.status = 'running'
      await this.saveAccountCopyJobs(jobs)
      try {
        const validation = await this.accountCopyValidate({ sourceStoreId: job.sourceStoreId, targetStoreId: job.targetStoreId, sourceSpuId: item.spuId, targetCategoryId: item.targetCategoryId, nameOverride: item.nameOverride })
        if (!validation.ready) throw new UserError('草稿阻断：' + validation.blockers.join(','))
        const pre = validation.validation?.pre
        const isLegal = Number(pre?.data?.isLegal)
        if (validation.validation?.stage !== 'validated' || isLegal !== 1) {
          item.status = 'blocked'
          item.validationError = (pre?.data?.validationErrorDetails || []).map((detail) => detail.errorMsg).filter(Boolean).join(' | ') || pre?.message || '平台预校验未通过'
          item.error = item.validationError
          await this.saveAccountCopyJobs(jobs)
          continue
        }
        const saved = await this.saveProductPayload(job.targetStoreId, validation.draft)
        if (!saved || saved.stage !== 'saved') throw new UserError('创建失败')
        item.createdSpuId = Number(saved.save?.data?.productId || 0)
        const detail = await this.readProductDetail(job.targetStoreId, item.createdSpuId)
        const vo = detail?.data?.uniProductVo || detail?.json?.data?.uniProductVo || {}
        item.skuIds = (vo.skus || []).map((sku) => Number(sku?.productSku?.productSkuId?.id || 0)).filter(Boolean)
        item.readback = { name: vo.name || '', skuCount: item.skuIds.length, expectedName: validation.draft?.uniProductVo?.name || '' }
        item.status = item.createdSpuId && item.skuIds.length ? 'created' : 'verification_failed'
      } catch (error) {
        item.status = 'failed'
        item.error = error instanceof Error ? error.message : String(error)
      }
      await this.saveAccountCopyJobs(jobs)
    }
    for (const item of job.items.filter((entry) => ['failed', 'verification_failed'].includes(entry.status))) {
      const source = this.productStore.listSpu(job.sourceStoreId, item.spuId)
      if (!source || !source.name) continue
      try {
        const matches = await this.searchStoreProductsByName(job.targetStoreId, source.name)
        const exact = matches.find((match) => match.name === source.name) || matches[0]
        if (!exact) continue
        item.status = 'created_recovered'
        item.createdSpuId = Number(exact.id) || 0
        item.skuIds = Array.isArray(exact.skuIds) ? exact.skuIds : []
        item.error = ''
        item.readback = { name: exact.name || '', skuCount: item.skuIds.length, expectedName: source.name, recoveredFromTarget: true }
      } catch (error) {
        item.recoveryError = error instanceof Error ? error.message : String(error)
      }
      await this.saveAccountCopyJobs(jobs)
    }
    const created = job.items.filter((item) => ['created', 'created_recovered'].includes(item.status)).length
    const failed = job.items.filter((item) => ['failed', 'verification_failed', 'blocked'].includes(item.status)).length
    job.status = failed === 0 ? 'succeeded' : (created > 0 ? 'partial' : 'blocked')
    try {
      job.sync = await this.syncStoreProducts(job.targetStoreId)
      job.syncedAt = now()
    } catch (error) {
      job.syncError = error instanceof Error ? error.message : String(error)
    }
    job.finishedAt = now()
    await this.saveAccountCopyJobs(jobs)
    return job
  }

  async accountCopyJobStatus(id) {
    const jobs = await this.loadAccountCopyJobs()
    return id ? (jobs.find((item) => item.id === id) || null) : jobs.slice(0, 20)
  }

  async retryAccountCopy(id) {
    const jobs = await this.loadAccountCopyJobs()
    const job = jobs.find((item) => item.id === id)
    if (!job) throw new UserError('账户复制任务不存在')
    const retryable = job.items.filter((item) => ['failed', 'verification_failed'].includes(item.status))
    if (retryable.length === 0) throw new UserError('没有可重试项')
    for (const item of retryable) {
      item.status = 'queued'
      item.error = ''
      item.createdSpuId = 0
      item.skuIds = []
    }
    job.status = 'queued'
    job.error = ''
    job.finishedAt = 0
    await this.saveAccountCopyJobs(jobs)
    setTimeout(() => { this.runAccountCopyJob(job.id).catch(() => {}) }, 0)
    return job
  }

  async productMigrationCreate(input = {}) {
    if (input.confirm !== true) throw new UserError('迁移创建必须显式 confirm=true')
    const sourceStoreId = String(input.sourceStoreId || '').trim()
    const targetStoreId = String(input.targetStoreId || '').trim()
    if (!['mw-11', 'mw-21'].includes(targetStoreId) || !['mw-11', 'mw-21'].includes(sourceStoreId)) throw new UserError('当前只允许测试门店 mw-11 / mw-21')
    const draft = await this.productMigrationDraft(input)
    if (!draft.ready) throw new UserError('迁移草稿仍有阻断项：' + draft.blockers.join(','))
    const validation = await this.validateProductPayload(targetStoreId, draft.draft)
    if (!validation || validation.stage !== 'validated' || Number(validation.pre?.data?.isLegal) !== 1) {
      return { created: false, blockers: ['PRE_VALIDATE_FAILED'], validation }
    }
    const saved = await this.saveProductPayload(targetStoreId, draft.draft)
    return { created: Boolean(saved && saved.stage === 'saved'), validation, saved }
  }

  async productMigrationValidate(input = {}) {
    const draft = await this.productMigrationDraft(input)
    if (!['mw-11', 'mw-21'].includes(String(input.targetStoreId || ''))) throw new UserError('迁移验证只允许 mw-11 / mw-21')
    const validation = await this.validateProductPayload(String(input.targetStoreId), draft.draft)
    return { draft: { source: draft.source, blockers: draft.blockers }, validation }
  }

  async productCategoryPreflight(storeId, spuId, categoryId) {
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const currentCategoryId = Number(vo.category?.categoryId || 0)
    const values = await this.fetchCategoryAttrValues(storeId, categoryId)
    const targetAttrs = Array.isArray(values?.attrAndValueList) ? values.attrAndValueList : []
    const currentAttrs = new Map((vo.categoryAttr || []).map(attr => [attr.name, { code: attr.code, values: (attr.productPropValues || []).map(v => v.value) }]))
    const missingRequired = []
    const required = []
    for (const attr of targetAttrs) {
      const name = String(attr.attrName || attr.name || '')
      if (!name) continue
      const isRequired = Number(attr.need || attr.required || attr.productPropMeta?.required || 0) === 1
      if (isRequired) required.push(name)
      if (isRequired && !currentAttrs.has(name)) missingRequired.push(name)
    }
    const removed = [...currentAttrs.keys()].filter(name => !targetAttrs.some(attr => String(attr.attrName || attr.name || '') === name))
    const templateReady = (await this.getSaveTemplate(storeId, spuId)) !== null
    return {
      storeId, spuId,
      currentCategoryId,
      targetCategoryId: categoryId,
      sameCategory: currentCategoryId === Number(categoryId),
      required,
      missingRequired,
      removedAttributes: removed,
      templateReady,
      feasible: missingRequired.length === 0 && templateReady,
      warning: !templateReady ? '缺少商品保存模板，归类写入前需先捕获模板' : (missingRequired.length ? '目标类目缺少必填属性：' + missingRequired.join('、') : (removed.length ? '目标类目不使用当前部分属性：' + removed.join('、') : '')),
    }
  }

  async productCategoryPlan(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const spuId = Number(input.spuId) || 0
    const categoryId = Number(input.categoryId) || 0
    const preflight = await this.productCategoryPreflight(storeId, spuId, categoryId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const current = new Map((vo.categoryAttr || []).map(attr => [String(attr.name || ''), { values: (attr.productPropValues || []).map(v => String(v.value)).filter(Boolean), raw: (attr.productPropValues || []) }]))
    const values = await this.fetchCategoryAttrValues(storeId, categoryId)
    const target = new Map()
    const targetSchema = new Map()
    for (const attr of Array.isArray(values?.attrAndValueList) ? values.attrAndValueList : []) {
      const name = String(attr.attrName || attr.name || '')
      if (!name) continue
      const options = (attr.valueList || []).map(v => ({ value: String(v.value), id: Number(v.valueId) || 0 })).filter(v => v.value)
      target.set(name, options.map(v => v.value))
      targetSchema.set(name, { code: Number(attr.attrId || attr.code) || 0, name, sequence: Number(attr.sequence) || 0, options })
    }
    const enrich = (name, valueNames, source, rawValues = []) => {
      const meta = targetSchema.get(name) || { code: 0, sequence: 0, options: [] }
      return { name, valueNames, source, code: meta.code, sequence: meta.sequence, options: meta.options.filter(option => valueNames.includes(option.value)), rawValues }
    }
    const alias = { '花材品种': '主花材', '主花材': '花材品种' }
    const mappings = Array.isArray(input.mapping) ? input.mapping : []
    const attributes = []
    const missing = []
    for (const name of preflight.required) {
      const currentEntry = current.get(name)
      const valuesNow = currentEntry?.values
      if (valuesNow && valuesNow.length) {
        attributes.push(enrich(name, valuesNow, 'same-name', currentEntry.raw || []))
        continue
      }
      const manual = mappings.find(item => String(item.name || '') === name)
      if (manual && Array.isArray(manual.valueNames) && manual.valueNames.length) {
        attributes.push(enrich(name, manual.valueNames.map(String), 'manual'))
        continue
      }
      const sourceName = alias[name]
      const sourceValues = sourceName ? current.get(sourceName)?.values : null
      const sourceRaw = sourceName ? current.get(sourceName)?.raw || [] : []
      const allowed = target.get(name) || []
      const derived = []
      for (const value of sourceValues || []) {
        const hit = allowed.find(candidate => candidate === value || candidate.includes(value) || value.includes(candidate))
        if (hit) derived.push(hit)
      }
      if (derived.length) attributes.push(enrich(name, [...new Set(derived)], sourceName + '→' + name, sourceRaw))
      else missing.push(name)
    }
    return { ...preflight, mappings: attributes, missing, removedAttributes: preflight.removedAttributes, feasible: missing.length === 0, warning: missing.length ? '仍缺少必填属性：' + missing.join('、') : (preflight.removedAttributes.length ? '计划可补齐必填属性；目标类目将移除：' + preflight.removedAttributes.join('、') : '属性迁移计划可用'), plan: { categoryId, attributes, removedAttributes: preflight.removedAttributes } }
  }

  async productCategoryMigrateDryRun(input = {}) {
    const plan = await this.productCategoryPlan(input)
    if (!plan.feasible) throw new UserError('迁移计划不可行：' + plan.warning)
    const approvals = await this.loadProductApprovals()
    const approval = { id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'category-migrate', status: 'pending', storeId: plan.storeId, spuId: plan.spuId, before: { categoryId: plan.currentCategoryId }, after: { categoryId: plan.targetCategoryId, attributes: plan.plan.attributes, removedAttributes: plan.plan.removedAttributes }, createdAt: now(), expiresAt: now() + 10 * 60000, requestedBy: String(input.requestedBy || 'agent') }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, plan, approval }
  }

  async approveProductCategoryMigrate(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '跨类目迁移必须显式 confirm=true')
    await this.assertWritesAllowed()
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'category-migrate') throw new UserError('迁移审批不存在')
    if (approval.status !== 'pending') throw new UserError('迁移审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('迁移审批已过期')
    await this.assertTestStore(approval.storeId)
    const template = await this.getSaveTemplate(approval.storeId, approval.spuId)
    if (!template?.uniProductVo) throw new UserError('该商品还没有保存模板，请先捕获模板')
    const tvo = JSON.parse(JSON.stringify(template.uniProductVo))
    tvo.category = { categoryId: approval.after.categoryId }
    tvo.categoryAttr = approval.after.attributes.map(attr => ({
      code: attr.code,
      name: attr.name,
      productPropMeta: { sequence: attr.sequence || 1 },
      productPropValues: (attr.valueNames || []).map((value, index) => {
        const option = (attr.options || []).find(item => item.value === value)
        const raw = (attr.rawValues || []).find(item => String(item.value) === String(value))
        return { id: option?.id || raw?.id || 0, value, sequence: index + 1, valueExtend: raw?.valueExtend ?? null, remark: raw?.remark ?? null }
      }),
    }))
    try {
      const save = await this.saveProductPayload(approval.storeId, { ...template, uniProductVo: tvo })
      const detail = await this.readProductDetail(approval.storeId, approval.spuId)
      const current = detail?.data?.uniProductVo || {}
      approval.save = save
      approval.readback = { categoryId: Number(current.category?.categoryId || 0), attributes: (current.categoryAttr || []).map(attr => ({ name: attr.name, values: (attr.productPropValues || []).map(v => v.value) })) }
      approval.verified = save?.stage === 'saved' && approval.readback.categoryId === approval.after.categoryId
      approval.status = approval.verified ? 'approved' : (save?.stage === 'saved' ? 'verification_failed' : 'failed')
      if (!approval.verified) approval.error = save?.save?.message || '类目迁移读回不一致'
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof Error ? error.message : String(error)
    }
    approval.approvedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval, verified: approval.verified === true }
  }

  async restoreCategoryMigration(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '恢复类目必须显式 confirm=true')
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'category-migrate') throw new UserError('迁移审批不存在')
    const template = await this.getSaveTemplate(approval.storeId, approval.spuId)
    if (!template?.uniProductVo) throw new UserError('没有原始保存模板，无法恢复')
    const save = await this.saveProductPayload(approval.storeId, template)
    const detail = await this.readProductDetail(approval.storeId, approval.spuId)
    const current = Number(detail?.data?.uniProductVo?.category?.categoryId || 0)
    approval.restore = save
    approval.restoredAt = now()
    approval.restoreReadback = { categoryId: current }
    approval.status = save?.stage === 'saved' && current === approval.before.categoryId ? 'restored' : 'restore_failed'
    await this.saveProductApprovals(approvals)
    return { approval, verified: approval.status === 'restored' }
  }

  async productCategoryDryRun(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const spuId = Number(input.spuId) || 0
    const categoryId = Number(input.categoryId) || 0
    if (!storeId || !spuId || !categoryId) throw new UserError('storeId、spuId、categoryId 必填')
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const before = { categoryId: Number(vo.category?.categoryId || vo.categoryId || 0), categoryName: vo.category?.categoryName || '' }
    const approvals = await this.loadProductApprovals()
    const approval = { id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'category-write', status: 'pending', storeId, spuId, before, after: { categoryId, categoryName: String(input.categoryName || '') }, createdAt: now(), expiresAt: now() + 10 * 60000, requestedBy: String(input.requestedBy || 'agent') }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval }
  }

  async approveProductCategoryWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '类目写入必须显式 confirm=true')
    await this.assertWritesAllowed()
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'category-write') throw new UserError('类目审批不存在')
    if (approval.status !== 'pending') throw new UserError('类目审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('类目审批已过期')
    await this.assertTestStore(approval.storeId)
    const template = await this.getSaveTemplate(approval.storeId, approval.spuId)
    if (!template?.uniProductVo) throw new UserError('该商品还没有保存模板，请先捕获模板')
    const tvo = JSON.parse(JSON.stringify(template.uniProductVo))
    tvo.category = { categoryId: approval.after.categoryId }
    try {
      const save = await this.saveProductPayload(approval.storeId, { ...template, uniProductVo: tvo })
      const detail = await this.readProductDetail(approval.storeId, approval.spuId)
      const current = Number(detail?.data?.uniProductVo?.category?.categoryId || 0)
      approval.save = save
      approval.readback = { categoryId: current }
      approval.verified = save?.stage === 'saved' && current === approval.after.categoryId
      approval.status = approval.verified ? 'approved' : (save?.stage === 'saved' ? 'verification_failed' : 'failed')
      if (approval.verified) {
        try { this.productStore.updateSpuCategory(approval.storeId, approval.spuId, approval.after.categoryName) } catch {}
        try {
          this.actionLedger.record({
            platform: 'meituan',
            actionId: 'product.category.write',
            target: { storeId: approval.storeId, spuId: approval.spuId },
            before: approval.before || {},
            after: approval.after || {},
            inverse: { action: 'product.category.write', categoryId: approval.before?.categoryId || 0 },
            baseline: { saveTemplate: true },
            verifyPrimary: 'product.category.read',
            verdict: approval.status,
            evidence: { approvalId: approval.id, readback: approval.readback },
            changeId: approval.changeId || '',
          })
        } catch {}
      }
      if (!approval.verified) approval.error = save?.save?.message || '类目读回不一致'
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof Error ? error.message : String(error)
    }
    approval.approvedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval, verified: approval.verified === true }
  }

  async suggestProductContent(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const spuId = Number(input.spuId) || 0
    if (!storeId || !spuId) throw new UserError('storeId 和 spuId 必填')
    await this.ensureProductPage(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const name = String(vo.name || '').trim()
    const sellingPoint = String(vo.sellingPoint || '').trim()
    const base = name.length >= 8 ? name : (name + ' 鲜花速递').trim()
    const title = base.slice(0, 45)
    const detailText = (name + (sellingPoint ? '。' + sellingPoint : '') + '。当日新鲜制作，支持门店配送。').slice(0, 200)
    return {
      storeId,
      spuId,
      source: 'template',
      titleCandidates: Array.from(new Set([title, (name.slice(0, 30) + ' 鲜花同城配送').slice(0, 45)])).filter(Boolean),
      detailCandidates: Array.from(new Set([detailText, (name + '。下单后新鲜制作，支持配送，具体以门店为准。').slice(0, 200)])).filter(Boolean),
    }
  }

  async preflightContentAction(action) {
    const detail = await this.readProductDetail(action.storeId, action.spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo，不能写内容')
    const categoryId = Number(vo?.category?.categoryId || vo?.categoryId || 0)
    if (!categoryId) throw new UserError('商品缺少平台类目，先补类目再写内容')
    if (action.kind === 'detail' && String(action.value || '').length > 200) throw new UserError('文字详情不能超过 200 个字符')
    if (action.kind === 'image') {
      const imageUrl = String(action.value || '').trim()
      if (!/^https?:\/\//i.test(imageUrl)) throw new UserError('主图地址必须是 http(s) URL')
      const clean = imageUrl.split('?')[0].toLowerCase()
      if (/\.(jpg|jpeg|png|bmp)$/.test(clean) === false && clean.includes('meituan.net') === false) throw new UserError('主图仅支持 jpg/jpeg/png/bmp 或美团图片地址')
    }
    return {
      before: action.kind === 'title' ? String(vo.name || '') : action.kind === 'image' ? String(vo?.basePic?.[0]?.productPicInfo?.picUrl || '') : String(vo.productTextDesc || ''),
      categoryId,
    }
  }

  async productTitleDryRun(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const spuId = Number(input.spuId) || 0
    const title = String(input.title || '').trim()
    if (!storeId || !spuId) throw new UserError('storeId 和 spuId 必填')
    if (title.length === 0 || title.length > 45) throw new UserError('标题长度必须在 1–45 个字符')
    await this.ensureProductPage(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const approvals = await this.loadProductApprovals()
    const approval = { id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'title-write', status: 'pending', storeId, spuId, before: { title: String(vo.name || '') }, after: { title }, createdAt: now(), expiresAt: now() + 10 * 60000, requestedBy: String(input.requestedBy || 'agent') }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval }
  }

  async approveProductTitleWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '标题写入必须显式 confirm=true')
    await this.assertWritesAllowed()
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'title-write') throw new UserError('标题审批不存在')
    if (approval.status !== 'pending') throw new UserError('标题审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('标题审批已过期')
    await this.assertTestStore(approval.storeId)
    await this.ensureProductPage(approval.storeId)
    const detail = await this.readProductDetail(approval.storeId, approval.spuId)
    const currentVo = detail?.data?.uniProductVo
    if (!currentVo) throw new UserError('商品详情缺少 uniProductVo')
    const tvo = JSON.parse(JSON.stringify(currentVo))
    if (!tvo.category || !Number(tvo.category.categoryId || 0)) {
      const categoryId = Number(tvo.categoryId || 0)
      if (!categoryId) throw new UserError('商品详情缺少类目，不能保存标题')
      tvo.category = { categoryId, categoryName: String(tvo.categoryName || ''), categoryIdPath: String(tvo.categoryIdPath || '') }
    }
    tvo.categoryId = Number(tvo.category.categoryId || 0)
    tvo.categoryName = String(tvo.category.categoryName || '')
    tvo.categoryIdPath = String(tvo.category.categoryIdPath || '')
    tvo.name = approval.after.title
    const template = { uniProductVo: tvo, itemProductType: 1, bizEntrance: 'pc-poi-unisave', extendInfo: { applyRecordIds: [] } }
    try {
      const save = await this.saveProductPayload(approval.storeId, { ...template, uniProductVo: tvo })
      const detail = await this.readProductDetail(approval.storeId, approval.spuId)
      const current = String(detail?.data?.uniProductVo?.name || '')
      approval.save = save
      approval.readback = { title: current }
      approval.verified = current === approval.after.title
      approval.status = approval.verified ? 'approved' : 'verification_failed'
      if (!approval.verified) approval.error = save?.save?.message || '标题读回不一致'
      else if (save?.stage !== 'saved') approval.error = '标题已读回一致；保存链提示：' + (save?.save?.message || save?.stage || '')
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof Error ? error.message : String(error)
    }
    approval.approvedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval, verified: approval.verified === true }
  }

  async productDetailDryRun(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const spuId = Number(input.spuId) || 0
    const text = String(input.text || '')
    if (!storeId || !spuId) throw new UserError('storeId 和 spuId 必填')
    if (text.length > 200) throw new UserError('文字详情不能超过 200 个字符')
    await this.ensureProductPage(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const approvals = await this.loadProductApprovals()
    const approval = { id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'detail-write', status: 'pending', storeId, spuId, before: { text: String(vo.productTextDesc || '') }, after: { text }, createdAt: now(), expiresAt: now() + 10 * 60000, requestedBy: String(input.requestedBy || 'agent') }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval }
  }

  async approveProductDetailWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '文字详情写入必须显式 confirm=true')
    await this.assertWritesAllowed()
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'detail-write') throw new UserError('文字详情审批不存在')
    if (approval.status !== 'pending') throw new UserError('文字详情审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('文字详情审批已过期')
    await this.assertTestStore(approval.storeId)
    const template = await this.getProductSavePayload(approval.storeId, approval.spuId)
    const tvo = template.uniProductVo
    tvo.productTextDesc = approval.after.text
    try {
      const save = await this.saveProductPayload(approval.storeId, { ...template, uniProductVo: tvo })
      let detail = null
      let current = ''
      for (let attempt = 0; attempt < 3; attempt += 1) {
        detail = await this.readProductDetail(approval.storeId, approval.spuId)
        current = String(detail?.data?.uniProductVo?.productTextDesc || '')
        if (current === approval.after.text) break
        await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 900 : 1500))
      }
      approval.save = save
      approval.readback = { text: current }
      approval.verified = save?.stage === 'saved' && current === approval.after.text
      approval.status = approval.verified ? 'approved' : (save?.stage === 'saved' ? 'verification_failed' : 'failed')
      if (!approval.verified) approval.error = save?.save?.message || '文字详情读回不一致'
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof Error ? error.message : String(error)
    }
    approval.approvedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval, verified: approval.verified === true }
  }

  async productImageDryRun(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const spuId = Number(input.spuId) || 0
    const imageUrl = String(input.imageUrl || '').trim()
    if (!storeId || !spuId) throw new UserError('storeId 和 spuId 必填')
    if (!/^https?:\/\//i.test(imageUrl)) throw new UserError('图片必须是 http(s) URL')
    await this.ensureProductPage(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const current = String(vo.basePic?.[0]?.productPicInfo?.picUrl || '')
    const approvals = await this.loadProductApprovals()
    const approval = { id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'image-write', status: 'pending', storeId, spuId, before: { imageUrl: current }, after: { imageUrl }, createdAt: now(), expiresAt: now() + 10 * 60000, requestedBy: String(input.requestedBy || 'agent') }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval }
  }

  async approveProductImageWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '图片写入必须显式 confirm=true')
    await this.assertWritesAllowed()
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval || approval.kind !== 'image-write') throw new UserError('图片审批不存在')
    if (approval.status !== 'pending') throw new UserError('图片审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('图片审批已过期')
    await this.assertTestStore(approval.storeId)
    const template = await this.getProductSavePayload(approval.storeId, approval.spuId)
    const tvo = JSON.parse(JSON.stringify(template.uniProductVo))
    const first = tvo.basePic?.[0] || { productPicInfo: { sequence: 1 }, productPicId: null, productPicExtend: '' }
    first.productPicInfo = { ...(first.productPicInfo || {}), picUrl: approval.after.imageUrl, sequence: first.productPicInfo?.sequence || 1 }
    tvo.basePic = [first, ...(tvo.basePic || []).slice(1)]
    try {
      const save = await this.saveProductPayload(approval.storeId, { ...template, uniProductVo: tvo })
      const detail = await this.readProductDetail(approval.storeId, approval.spuId)
      const current = String(detail?.data?.uniProductVo?.basePic?.[0]?.productPicInfo?.picUrl || '')
      approval.save = save
      approval.readback = { imageUrl: current }
      approval.verified = save?.stage === 'saved' && current === approval.after.imageUrl
      approval.status = approval.verified ? 'approved' : (save?.stage === 'saved' ? 'verification_failed' : 'failed')
      if (!approval.verified) approval.error = save?.save?.message || '图片读回不一致'
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof Error ? error.message : String(error)
    }
    approval.approvedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval, verified: approval.verified === true }
  }

  async productAudit(limit = 100) {
    const approvals = await this.loadProductApprovals()
    return approvals.slice(0, Math.max(1, Math.min(200, Number(limit) || 100))).map(item => ({
      id: item.id,
      kind: item.kind || (item.items ? 'batch-sku' : 'single-sku'),
      status: item.status,
      storeId: item.storeId || item.stores?.[0] || '',
      spuId: item.spuId || item.items?.[0]?.spuId || 0,
      action: item.action || (item.kind === 'tag-write' ? 'tag' : item.kind === 'attribute-write' ? 'attr' : item.kind === 'category-write' ? 'category' : item.kind === 'category-migrate' ? 'category.migrate' : item.kind === 'title-write' ? 'title' : item.kind === 'detail-write' ? 'detail' : item.kind === 'image-write' ? 'image' : ''),
      value: item.value ?? item.title ?? item.tagName ?? item.after?.title ?? item.after?.text ?? item.after?.imageUrl ?? '',
      createdAt: item.createdAt || item.approvedAt || item.at || 0,
      verified: item.verified === true,
      error: item.error || '',
      itemCount: Array.isArray(item.items) ? item.items.length : Array.isArray(item.matrix) ? item.matrix.length : 1,
    }))
  }

  productActivityPreview(input = {}) {
    const kind = input.discountType === 'amount' ? 'amount' : 'rate'
    const value = Number(input.discountValue)
    const items = (Array.isArray(input.items) ? input.items : []).slice(0, 100).map(item => ({ storeId: String(item.storeId || ''), skuId: Number(item.skuId) || 0, price: Number(item.price) || 0 }))
    for (const storeId of new Set(items.map(item => item.storeId).filter(Boolean))) this.assertTestStore(storeId)
    const maxProducts = Math.max(1, Math.min(100, Number(input.maxProducts) || 20))
    const budgetCap = Number(input.budgetCap)
    const startAt = String(input.startAt || '').trim()
    const endAt = String(input.endAt || '').trim()
    const audience = ['all', 'new', 'store_new'].includes(String(input.audience)) ? String(input.audience) : 'all'
    const days = (Array.isArray(input.days) ? input.days : [1, 2, 3, 4, 5, 6, 7]).map(Number).filter(day => day >= 1 && day <= 7)
    const timeStart = String(input.timeStart || '00:00')
    const timeEnd = String(input.timeEnd || '23:59')
    const autoExtend = input.autoExtend !== false
    const blockers = []
    if (!Number.isFinite(value) || value <= 0) blockers.push('折扣值必须大于 0')
    if (kind === 'rate' && value >= 100) blockers.push('折扣率必须小于 100%')
    if (items.length === 0) blockers.push('至少选择一个商品')
    if (items.length > maxProducts) blockers.push('商品数超过上限：' + maxProducts)
    if (days.length === 0) blockers.push('至少选择一个周期日')
    if (!/^\d{2}:\d{2}$/.test(timeStart) || !/^\d{2}:\d{2}$/.test(timeEnd)) blockers.push('生效时段格式不正确')
    else if (timeEnd <= timeStart) blockers.push('生效结束时间必须晚于开始时间')
    if (startAt && endAt) {
      const start = Date.parse(startAt); const end = Date.parse(endAt)
      if (!Number.isFinite(start) || !Number.isFinite(end)) blockers.push('活动日期格式不正确')
      else if (end <= start) blockers.push('结束时间必须晚于开始时间')
    }
    const rows = items.map(item => {
      if (item.price <= 0) { blockers.push('SKU ' + item.skuId + ' 没有有效价格'); return { ...item, afterPrice: 0, discount: 0 } }
      const afterPrice = kind === 'rate' ? item.price * (1 - value / 100) : item.price - value
      const discount = item.price - afterPrice
      if (afterPrice <= 0) blockers.push('SKU ' + item.skuId + ' 折后价必须大于 0')
      return { ...item, afterPrice: Math.round(afterPrice * 100) / 100, discount: Math.round(discount * 100) / 100 }
    })
    const totalDiscount = Math.round(rows.reduce((sum, row) => sum + row.discount, 0) * 100) / 100
    if (Number.isFinite(budgetCap) && budgetCap >= 0 && totalDiscount > budgetCap) blockers.push('折扣总额超过预算：' + totalDiscount + ' > ' + budgetCap)
    return { kind, value, items: rows, settings: { startAt, endAt, audience, days, timeStart, timeEnd, autoExtend }, totals: { products: rows.length, totalDiscount, budgetCap: Number.isFinite(budgetCap) ? budgetCap : null }, blockers, feasible: blockers.length === 0, requiresManualConfirm: true, maxLevel: rows.length > 1 ? 4 : 3 }
  }

  async productDeletePreview(storeId, spuId) {
    this.assertTestStore(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const skus = Array.isArray(vo.skus) ? vo.skus : []
    const stock = skus.reduce((sum, sku) => sum + (Number(sku.stock) || 0), 0) || Number(vo.totalStock) || 0
    const sellStatus = Number(vo.sellStatus) || 0
    const blockers = []
    if (sellStatus === 0) blockers.push('商品仍在售，需先下架')
    if (stock > 0) blockers.push('商品仍有库存：' + stock)
    return { storeId, spuId, name: vo.name || '', sellStatus, stock, blockers, deletable: blockers.length === 0, requiresManualConfirm: true }
  }

  async productCreatePreview(input = {}) {
    const storeId = String(input.storeId || '').trim()
    this.assertTestStore(storeId)
    const name = String(input.name || '').trim()
    const categoryId = Number(input.categoryId) || 0
    const imageUrl = String(input.imageUrl || '').trim()
    const price = Number(input.price)
    const stock = Number(input.stock)
    const blockers = []
    if (!storeId) blockers.push('缺少门店')
    if (name.length < 1 || name.length > 45) blockers.push('商品名称需 1–45 字')
    if (!categoryId) blockers.push('缺少类目')
    if (!/^https?:\/\//i.test(imageUrl)) blockers.push('缺少有效主图 URL')
    if (!Number.isFinite(price) || price <= 0) blockers.push('价格必须大于 0')
    if (!Number.isFinite(stock) || stock < 0) blockers.push('库存不能为负')
    return { storeId, draft: { name, categoryId, imageUrl, price: Number.isFinite(price) ? price : 0, stock: Number.isFinite(stock) ? stock : 0, sellStatus: 1 }, blockers, creatable: blockers.length === 0, requiresManualConfirm: true }
  }

  async productAuditCsv(limit = 500) {
    const rows = await this.productAudit(limit)
    const headers = ['id', 'action', 'kind', 'status', 'storeId', 'spuId', 'verified', 'itemCount', 'createdAt', 'error']
    const escape = value => '"' + String(value ?? '').replace(/"/g, '""') + '"'
    return [headers.join(','), ...rows.map(row => headers.map(key => escape(row[key])).join(','))].join('\r\n')
  }

  async scanProductAlerts() {
    const approvals = await this.loadProductApprovals()
    const alerts = await this.listAlerts(200)
    const existing = new Set(alerts.map(alert => alert.context?.approvalId).filter(Boolean))
    const failedStatuses = new Set(['failed', 'verification_failed', 'rollback_failed', 'restore_failed'])
    let created = 0
    for (const approval of approvals) {
      if (!failedStatuses.has(approval.status)) continue
      if (existing.has(approval.id)) continue
      await this.raiseAlert({ level: 'error', code: 'PRODUCT_WRITE_FAILED', message: (approval.name || approval.kind || '商品写入') + ' 失败：' + (approval.error || approval.status), context: { approvalId: approval.id, storeId: approval.storeId, spuId: approval.spuId, status: approval.status } })
      created += 1
    }
    return { created, scanned: approvals.length }
  }

  async captureNetwork(storeId, seconds = 20) {
    this.assertTestStore(storeId)
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('门店未运行')
    const duration = Math.max(3, Math.min(120, Number(seconds) || 20))
    const events = []
    const off = session.cdp.on('Network.requestWillBeSent', params => {
      const request = params?.request || {}
      const method = String(request.method || '')
      if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) return
      events.push({ at: now(), method, url: request.url, postData: String(request.postData || '').slice(0, 4000) })
    })
    await new Promise(resolve => setTimeout(resolve, duration * 1000))
    off()
    return { storeId, seconds: duration, count: events.length, events }
  }

  async loadProductDrafts() {
    try { const raw = JSON.parse(await fsp.readFile(this.productDraftFile, 'utf8')); return Array.isArray(raw?.drafts) ? raw.drafts : [] } catch { return [] }
  }

  async saveProductDrafts(drafts) {
    await fsp.writeFile(this.productDraftFile, JSON.stringify({ version: 1, drafts: drafts.slice(0, 200) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async createProductDraft(input = {}) {
    const preview = await this.productCreatePreview(input)
    if (!preview.creatable) throw new UserError('草稿校验失败：' + preview.blockers.join('；'))
    const drafts = await this.loadProductDrafts()
    const draft = { id: 'draft-' + now() + '-' + Math.random().toString(36).slice(2, 6), ...preview.draft, status: 'draft', createdAt: now(), platformWritten: false }
    drafts.unshift(draft)
    await this.saveProductDrafts(drafts)
    return draft
  }

  async removeProductDraft(id) {
    const drafts = await this.loadProductDrafts()
    const next = drafts.filter(item => item.id !== id)
    await this.saveProductDrafts(next)
    return { removed: drafts.length - next.length }
  }

  async loadProductRecycle() {
    try { const raw = JSON.parse(await fsp.readFile(this.productRecycleFile, 'utf8')); return Array.isArray(raw?.items) ? raw.items : [] } catch { return [] }
  }

  async saveProductRecycle(items) {
    await fsp.writeFile(this.productRecycleFile, JSON.stringify({ version: 1, items: items.slice(0, 200) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async productDeleteApply(input = {}) {
    if (input.confirm !== true) throw new UserError('删除商品必须显式 confirm=true')
    const storeId = String(input.storeId || '').trim()
    const skuIds = [...new Set((Array.isArray(input.skuIds) ? input.skuIds : []).map(Number).filter(Boolean))].slice(0, 50)
    if (!storeId || skuIds.length === 0) throw new UserError('storeId 和 skuIds 必填')
    if (input.testMode === true && !['mw-11', 'mw-21'].includes(storeId)) throw new UserError('测试模式只允许 mw-11 / mw-21')
    const store = this.findStore(storeId)
    if (!store) throw new UserError('门店不存在')
    const spuIds = [...new Set((Array.isArray(input.spuIds) ? input.spuIds : []).map(Number).filter(Boolean))].slice(0, 50)
    if (spuIds.length > 0) {
      for (const spuId of spuIds) {
        let preview
        try {
          preview = await this.productDeletePreview(storeId, spuId)
        } catch (error) {
          throw new UserError('删除前检查失败：' + (error instanceof Error ? error.message : String(error)))
        }
        if (preview.deletable !== true) throw new UserError('商品 ' + spuId + ' 不可删除：' + preview.blockers.join('；'))
      }
    }
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('门店未运行')
    const response = await this.postStoreProductForm(storeId, '/reuse/sc/product/food/w/batchDelete', {
      v2: 1,
      viewStyle: 0,
      skuIds: skuIds.join(','),
      opTab: 0,
      tagCat: 0,
      wmPoiId: store.platformStoreId || '',
      packageConfirmFlag: false,
    })
    const ok = Number(response.json?.code) === 0
    const recycle = await this.loadProductRecycle()
    recycle.unshift({ id: 'recycle-' + now() + '-' + Math.random().toString(36).slice(2, 6), storeId, skuIds, at: now(), status: ok ? 'deleted' : 'failed', platformDeleted: ok, note: ok ? '平台批量删除已执行（回收站语义）' : '删除请求失败' })
    await this.saveProductRecycle(recycle)
    return { ok, skuIds, response: response.json, status: response.status }
  }

  async addProductToRecycle(input = {}) {
    const storeId = String(input.storeId || '').trim()
    this.assertTestStore(storeId)
    const spuId = Number(input.spuId) || 0
    const snapshot = await this.loadProductSnapshot(storeId)
    const row = this.flattenProductSnapshot(snapshot).find(item => Number(item.spuId) === spuId)
    if (!row) throw new UserError('快照中没有该商品')
    const items = await this.loadProductRecycle()
    if (!items.some(item => item.storeId === storeId && item.spuId === spuId)) {
      items.unshift({ id: 'recycle-' + now() + '-' + Math.random().toString(36).slice(2, 6), storeId, spuId, name: row.name, at: now(), status: 'pending', platformDeleted: false, note: '仅本地回收站，平台商品未删除' })
      await this.saveProductRecycle(items)
    }
    return items.find(item => item.storeId === storeId && item.spuId === spuId)
  }

  async restoreProductFromRecycle(id) {
    const items = await this.loadProductRecycle()
    const next = items.filter(item => item.id !== id)
    await this.saveProductRecycle(next)
    return { restored: items.length - next.length }
  }

  async loadActivityPlans() {
    try { const raw = JSON.parse(await fsp.readFile(this.productActivityPlanFile, 'utf8')); return Array.isArray(raw?.plans) ? raw.plans : [] } catch { return [] }
  }

  async saveActivityPlans(plans) {
    await fsp.writeFile(this.productActivityPlanFile, JSON.stringify({ version: 1, plans: plans.slice(0, 200) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async createActivityPlan(input = {}) {
    const preview = this.productActivityPreview(input)
    if (!preview.feasible) throw new UserError('活动预检失败：' + preview.blockers.join('；'))
    const plans = await this.loadActivityPlans()
    const plan = { id: 'activity-' + now() + '-' + Math.random().toString(36).slice(2, 6), name: String(input.name || '折扣活动计划'), kind: preview.kind, value: preview.value, settings: preview.settings, items: preview.items, totals: preview.totals, status: 'draft', platformWritten: false, createdAt: now() }
    plans.unshift(plan)
    await this.saveActivityPlans(plans)
    return plan
  }

  async removeActivityPlan(id) {
    const plans = await this.loadActivityPlans()
    const next = plans.filter(item => item.id !== id)
    await this.saveActivityPlans(next)
    return { removed: plans.length - next.length }
  }

  async queryStoreDiscounts(storeId) {
    const session = this.sessionFor(storeId)
    const store = session.store
    const base = { storeId, storeName: store?.name || storeId, brandName: store?.brandName || '', platformStoreId: store?.platformStoreId || '', rows: [], error: '' }
    if (session.state !== 'running') return { ...base, status: 'stopped', error: '门店未运行' }
    const poiId = String(store?.platformStoreId || '').trim()
    if (!poiId) return { ...base, status: 'error', error: '缺少平台门店 ID' }
    try {
      const expression = `(async () => {
        const all = [];
        const seen = new Set();
        let last = null;
        for (let pageNo = 1; pageNo <= 20; pageNo += 1) {
          const res = await fetch('https://shangoue.meituan.com/sg/business/item/activity/query/pageList?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
            body: JSON.stringify({ actType: 17, page: { pageNo, pageSize: 100 }, queryReq: { source: [-1], actStatus: 101 }, alonePoi: true, loginPoiId: ${JSON.stringify(poiId)} })
          });
          const json = await res.json();
          last = json;
          if (!json || json.code !== 0) return json;
          const items = json?.data?.respPage?.pageContent || [];
          for (const item of items) {
            const key = String(item.itemActId || item.actId || '') + ':' + String(item.skuId || '');
            if (seen.has(key)) continue;
            seen.add(key);
            all.push(item);
          }
          if (items.length < 100) break;
        }
        return { ...last, data: { ...last.data, respPage: { ...(last.data?.respPage || {}), pageContent: all } } };
      })()`
      const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
      const json = result?.result?.value
      if (!json || json.code !== 0) return { ...base, status: 'error', error: json?.message || '折扣查询失败' }
      const list = json?.data?.respPage?.pageContent || []
      try {
        this.platformStore.capture({
          platform: 'meituan', storeId, source: 'discount.activity.query.pageList',
          endpoint: '/sg/business/item/activity/query/pageList',
          entities: list.map((item, index) => ({ entityType: 'discount_activity_sku', platformId: String(item.itemActId || item.actId || index) + ':' + String(item.skuId || index), raw: item })),
        })
        const activityMap = new Map()
        for (const item of list) {
          const id = String(item.itemActId || item.actId || '')
          if (id && !activityMap.has(id)) activityMap.set(id, item)
        }
        this.platformStore.capture({
          platform: 'meituan', storeId, source: 'discount.activity.query.pageList',
          endpoint: '/sg/business/item/activity/query/pageList',
          entities: [...activityMap.entries()].map(([id, item]) => ({ entityType: 'discount_activity', platformId: id, raw: item })),
        })
      } catch (error) { log('platform discount capture failed', error) }
      const statusLabel = { 1: '未开始', 2: '进行中', 3: '已结束', 4: '已下线' }
      const rows = list.map(item => {
        const originalPrice = Number(item.originalPrice) || 0
        const actPrice = Number(item.actPrice) || 0
        const discount = Number(item.discount) || 0
        return {
          storeId, storeName: store?.name || storeId, platformStoreId: poiId,
          brandName: store?.brandName || '', city: this.discountCity(store),
          skuId: Number(item.skuId) || 0, spuId: Number(item.spuId) || 0,
          productName: String(item.itemName || '').trim(), spec: String(item.spec || '').trim(),
          category: '',
          startAt: Number(item.startTime) ? Number(item.startTime) * 1000 : 0,
          endAt: Number(item.endTime) ? Number(item.endTime) * 1000 : 0,
          weeks: String(item.weeks || ''), period: String(item.period || ''),
          originalPrice, expectedPrice: actPrice, discount: discount || (originalPrice ? Math.round((actPrice / originalPrice) * 1000) / 100 : 0),
          discountLabel: discount ? String(discount).replace(/\.0$/, '') + '折' : (originalPrice ? Math.round((actPrice / originalPrice) * 1000) / 10 + '折' : '-'),
          savings: Math.round((originalPrice - actPrice) * 100) / 100,
          activityId: String(item.itemActId || item.actId || ''),
          activityName: String(item.actName || item.activityName || item.itemActName || item.name || '').trim(),
          status: statusLabel[item.actStatus] || '未知', statusCode: item.actStatus,
          orders: null, gmv: null, discountCost: null, roi: null, effectAvailable: false,
        }
      }).filter(row => row.productName)
      return { ...base, status: 'ok', rows }
    } catch (error) {
      return { ...base, status: 'error', error: error instanceof Error ? error.message : String(error) }
    }
  }

  async queryStoreActivityHistory(storeId) {
    const session = this.sessionFor(storeId)
    const store = session.store
    const base = { storeId, storeName: store?.name || storeId, rows: [], status: 'ok', error: '' }
    if (session.state !== 'running') return { ...base, status: 'stopped', error: '门店未运行' }
    const poiId = String(store?.platformStoreId || '').trim()
    if (!poiId) return { ...base, status: 'error', error: '缺少平台门店 ID' }
    try {
      const expression = `(async () => {
        const all = [];
        const seen = new Set();
        let last = null;
        for (let pageNo = 1; pageNo <= 20; pageNo += 1) {
          const res = await fetch('https://shangoue.meituan.com/sg/business/item/activity/query/pageList?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
            body: JSON.stringify({ actType: 17, page: { pageNo, pageSize: 100 }, queryReq: { source: [-1] }, alonePoi: true, loginPoiId: ${JSON.stringify(poiId)} })
          });
          const json = await res.json();
          last = json;
          if (!json || json.code !== 0) return json;
          const items = json?.data?.respPage?.pageContent || [];
          for (const item of items) {
            const key = String(item.itemActId || item.actId || '') + ':' + String(item.skuId || '');
            if (seen.has(key)) continue;
            seen.add(key);
            all.push(item);
          }
          if (items.length < 100) break;
        }
        return { ...last, data: { ...last.data, respPage: { ...(last.data?.respPage || {}), pageContent: all } } };
      })()`
      const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 })
      const json = result?.result?.value
      if (!json || json.code !== 0) return { ...base, status: 'error', error: json?.message || '活动历史查询失败' }
      const label = { 1: '未开始', 2: '进行中', 3: '已结束', 4: '已下线' }
      const list = json?.data?.respPage?.pageContent || []
      const rows = list.map(item => {
        const startAt = Number(item.startTime) ? Number(item.startTime) * 1000 : 0
        const endAt = Number(item.endTime) ? Number(item.endTime) * 1000 : 0
        return {
          storeId,
          storeName: store?.name || storeId,
          platformStoreId: poiId,
          skuId: Number(item.skuId) || 0,
          spuId: Number(item.spuId) || 0,
          productName: String(item.itemName || '').trim(),
          activityId: String(item.itemActId || item.actId || ''),
          activityStatus: Number(item.actStatus) || 0,
          status: label[item.actStatus] || '未知',
          startAt,
          endAt,
          originalPrice: Number(item.originalPrice) || 0,
          expectedPrice: Number(item.actPrice) || 0,
        }
      }).filter(row => row.productName)
      return { ...base, rows, total: rows.length }
    } catch (error) {
      return { ...base, status: 'error', error: error instanceof Error ? error.message : String(error) }
    }
  }

  activityJoinContractPath() {
    return path.join(this.dataDir, 'activity-join-contract.json')
  }

  async loadActivityJoinContract() {
    const fallback = {
      version: 1,
      status: 'unverified',
      joinEndpoint: null,
      method: 'POST',
      payloadTemplate: null,
      readback: 'discount.activity.query.pageList',
      rollbackEndpoint: '/sg/business/item/activity/batch/offline',
      verifiedAt: 0,
      verifiedBy: '',
      evidence: '',
      reason: '尚未捕获平台“商品加入活动”写接口；禁止猜测调用',
      knownEndpoints: [
        { endpoint: '/sg/business/item/activity/query/pageList', purpose: '活动查询', verified: true },
        { endpoint: '/sg/business/item/activity/batch/offline', purpose: '活动下线', verified: true },
        { endpoint: '/sg/business/item/activity/batch/modify/saleFood', purpose: '活动折扣修改', verified: true },
      ],
    }
    try {
      const raw = JSON.parse(await fsp.readFile(this.activityJoinContractPath(), 'utf8'))
      return { ...fallback, ...raw, knownEndpoints: raw.knownEndpoints || fallback.knownEndpoints }
    } catch {
      return fallback
    }
  }

  async discountJoinPreview(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const activityId = String(input.activityId || '').trim()
    const skuId = Number(input.skuId) || 0
    if (!storeId || !activityId || !skuId) throw new UserError('storeId、activityId、skuId 必填')
    const store = this.findStore(storeId)
    if (!store) throw new UserError('门店不存在')
    const contract = await this.loadActivityJoinContract()
    const discounts = await this.queryStoreDiscounts(storeId)
    if (discounts.status !== 'ok') throw new UserError('活动查询失败：' + (discounts.error || discounts.status))
    const activityRows = (discounts.rows || []).filter((row) => String(row.activityId) === activityId && row.status === '进行中')
    if (activityRows.length === 0) throw new UserError('目标活动不存在或不是进行中')
    const activity = activityRows[0]
    const product = (this.productStore.listSkus({ storeId, limit: 5000 }) || []).find((item) => Number(item.skuId) === skuId)
    if (!product) throw new UserError('SKU 不存在')
    const blockers = []
    if (Number(product.sellStatus) !== 0) blockers.push({ code: 'NOT_ON_SALE', message: '商品不在售' })
    if (Number(product.price) <= 0) blockers.push({ code: 'INVALID_PRICE', message: '商品价格无效' })
    const other = (discounts.rows || []).filter((row) => Number(row.skuId) === skuId && row.status === '进行中')
    if (other.some((row) => String(row.activityId) === activityId)) blockers.push({ code: 'ALREADY_IN_ACTIVITY', message: 'SKU 已在目标活动' })
    else if (other.length > 0) blockers.push({ code: 'HAS_OTHER_ACTIVITY', message: 'SKU 已有其他进行中活动：' + other.map((row) => row.activityId).join(',') })
    if (contract.status !== 'verified' || !contract.joinEndpoint) blockers.push({ code: 'CONTRACT_UNVERIFIED', message: contract.reason || '加入活动接口契约未验证' })
    if (Array.isArray(contract.allowedStoreIds) && !contract.allowedStoreIds.includes(storeId)) blockers.push({ code: 'STORE_NOT_ALLOWED', message: '契约未绑定该门店：' + storeId })
    const discountValue = Number(activity.discount) || 0
    const expectedPrice = discountValue > 0 ? Math.round(Number(product.price) * discountValue) / 10 : 0
    const approvals = await this.loadProductApprovals()
    const approval = {
      id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8),
      kind: 'activity-join',
      status: 'pending',
      storeId,
      activityId,
      skuId,
      skuName: product.name || '',
      activityName: activity.productName || '',
      beforePrice: Number(product.price) || 0,
      expectedPrice,
      discount: discountValue,
      contractVersion: contract.version,
      contractStatus: contract.status,
      blockers,
      createdAt: now(),
      expiresAt: now() + 10 * 60000,
      requestedBy: String(input.requestedBy || 'agent'),
    }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    this.actionLedger.record({
      platform: 'meituan',
      actionId: 'discount.join.preview',
      target: { storeId, activityId, skuId },
      before: { price: approval.beforePrice, activities: other.map((row) => row.activityId) },
      after: { expectedPrice },
      inverse: null,
      verifyPrimary: 'discount.activity.read',
      verdict: blockers.length ? 'blocked' : 'preview',
      evidence: { approvalId: approval.id, contractStatus: contract.status, blockers },
      changeId: '',
    })
    return {
      dryRun: true,
      requiresConfirmation: true,
      platformWrite: false,
      contract,
      approval,
      activity: {
        activityId: activity.activityId,
        name: activity.productName || '',
        discount: activity.discount,
        discountLabel: activity.discountLabel,
        startAt: activity.startAt,
        endAt: activity.endAt,
      },
      item: {
        skuId,
        name: product.name || '',
        code: product.code || '',
        beforePrice: Number(product.price) || 0,
        expectedPrice,
        stock: Number(product.stock) || 0,
      },
      blockers,
    }
  }

  async discountJoinApply(input = {}) {
    const approvalId = String(input.approvalId || '').trim()
    if (!approvalId) throw new UserError('approvalId 必填')
    if (input.confirm !== true) throw new UserError('加入活动必须显式 confirm=true')
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find((item) => item.id === approvalId)
    if (!approval || approval.kind !== 'activity-join') throw new UserError('加入活动审批不存在')
    if (approval.status !== 'pending') throw new UserError('审批已处理：' + approval.status)
    if (approval.expiresAt < now()) throw new UserError('审批已过期')
    await this.assertWritesAllowed()
    const contract = await this.loadActivityJoinContract()
    const allowedWritable = this.isTestStore(approval.storeId) || (Array.isArray(contract.grayStoreIds) && contract.grayStoreIds.includes(approval.storeId))
    if (!allowedWritable) throw new UserError('门店不在活动写入白名单：' + approval.storeId)
    if (contract.status !== 'verified' || !contract.joinEndpoint) {
      approval.status = 'blocked'
      approval.blockedAt = now()
      approval.blockedReason = contract.reason || '加入活动接口契约未验证'
      await this.saveProductApprovals(approvals)
      this.actionLedger.record({
        platform: 'meituan',
        actionId: 'discount.join.write',
        target: { storeId: approval.storeId, activityId: approval.activityId, skuId: approval.skuId },
        before: { price: approval.beforePrice },
        after: { expectedPrice: approval.expectedPrice },
        inverse: null,
        verifyPrimary: 'discount.activity.read',
        verdict: 'blocked',
        evidence: { approvalId, contractStatus: contract.status, reason: approval.blockedReason },
        changeId: '',
      })
      throw new UserError('加入活动被阻断：' + approval.blockedReason)
    }
    if (Array.isArray(contract.allowedStoreIds) && !contract.allowedStoreIds.includes(approval.storeId)) {
      throw new UserError('契约尚未绑定该门店：' + approval.storeId)
    }
    if (Array.isArray(approval.blockers) && approval.blockers.length > 0) {
      approval.status = 'blocked'
      approval.blockedAt = now()
      approval.blockedReason = '预览存在阻断项：' + approval.blockers.map((item) => item.code || item.message || String(item)).join(',')
      await this.saveProductApprovals(approvals)
      throw new UserError(approval.blockedReason)
    }
    const store = this.findStore(approval.storeId)
    const session = this.sessionFor(approval.storeId)
    if (!store || session.state !== 'running') throw new UserError('门店未运行，不能加入活动')
    const platformStoreId = Number(store.platformStoreId) || 0
    if (!platformStoreId) throw new UserError('缺少平台门店 ID')
    const startTime = Math.floor(Date.now() / 86400000) * 86400000
    const stopTime = startTime + 2 * 86400000
    const actRatio = Number(approval.discount) || 0
    if (!actRatio) throw new UserError('审批缺少折扣率')
    const actName = 'P3-' + Date.now().toString(36)
    const payload = {
      actType: 17,
      wmPoiId: String(platformStoreId),
      singlePoiId: platformStoreId,
      actInfoStr: JSON.stringify({
        actName,
        startTime,
        stopTime,
        weeks: '1,2,3,4,5,6,7',
        time: '00:00-23:59',
        applyCustomer: 0,
        autoDelayDays: 0,
      }),
      itemListStr: JSON.stringify([{
        orderLimit: -1,
        dayLimit: -1,
        chargeType: 1,
        actRatio,
        skuVoList: [{ poiId: platformStoreId, skuId: approval.skuId }],
      }]),
    }
    if (contract.acctId) payload.acctId = Number(contract.acctId)
    else if (store.account?.acctId) payload.acctId = Number(store.account.acctId)
    if (contract.acctIds && contract.acctIds[approval.storeId]) payload.acctId = Number(contract.acctIds[approval.storeId])
    const expression = `(async () => {
      const res = await fetch(${JSON.stringify(contract.joinEndpoint + '?yodaReady=h5&csecplatform=4&csecversion=4.3.0')}, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: ${JSON.stringify(JSON.stringify(payload))}
      });
      let json = null; try { json = await res.json(); } catch (error) { json = { parseError: String(error) }; }
      return { status: res.status, json };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
    const response = result?.result?.value || {}
    const code = Number(response?.json?.code)
    if (code !== 0) {
      approval.status = 'failed'
      approval.failedAt = now()
      approval.error = response?.json?.message || response?.json?.msg || '平台创建活动失败'
      await this.saveProductApprovals(approvals)
      this.actionLedger.record({
        platform: 'meituan',
        actionId: 'discount.join.write',
        target: { storeId: approval.storeId, activityId: approval.activityId, skuId: approval.skuId },
        before: { price: approval.beforePrice },
        after: { expectedPrice: approval.expectedPrice },
        inverse: null,
        verifyPrimary: 'discount.activity.read',
        verdict: 'failed',
        evidence: { approvalId, response, payload },
        changeId: '',
      })
      throw new UserError('平台创建活动失败：' + approval.error)
    }
    const parentActivityId = String(response?.json?.data || '')
    let readback = null
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await sleep(1500)
      const discounts = await this.queryStoreDiscounts(approval.storeId)
      const row = (discounts.rows || []).find((item) => Number(item.skuId) === approval.skuId && item.status === '进行中')
      if (row) { readback = row; break }
    }
    if (!readback) {
      let cleanup = null
      if (parentActivityId) {
        try {
          const cleanupPayload = { actType: 17, itemActList: [{ id: Number(parentActivityId), poiId: platformStoreId, skuId: approval.skuId }] }
          const cleanupExpression = `(async () => {
            const res = await fetch('/sg/business/item/activity/batch/offline?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
              body: ${JSON.stringify(JSON.stringify(cleanupPayload))}
            });
            let json = null; try { json = await res.json(); } catch (error) { json = { parseError: String(error) }; }
            return { status: res.status, json };
          })()`
          const cleanupResult = await session.cdp.send('Runtime.evaluate', { expression: cleanupExpression, awaitPromise: true, returnByValue: true, timeout: 30000 })
          cleanup = cleanupResult?.result?.value || null
          if (cleanup?.json?.code !== 0) {
            const retryPayload = cleanupPayload
            const retryExpression = `(async () => {
              const res = await fetch('/sg/business/item/activity/batch/offline?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
                body: ${JSON.stringify(JSON.stringify(cleanupPayload))}
              });
              let json = null; try { json = await res.json(); } catch (error) { json = { parseError: String(error) }; }
              return { status: res.status, json };
            })()`
            const retryResult = await session.cdp.send('Runtime.evaluate', { expression: retryExpression, awaitPromise: true, returnByValue: true, timeout: 30000 })
            cleanup = retryResult?.result?.value || cleanup
          }
        } catch (error) {
          cleanup = { error: error instanceof Error ? error.message : String(error) }
        }
      }
      approval.cleanup = cleanup
      approval.status = cleanup?.json?.code === 0 ? 'verification_failed_cleaned' : 'verification_failed'
      approval.failedAt = now()
      approval.error = '创建返回成功但读回未发现活动 SKU'
      approval.parentActivityId = parentActivityId
      await this.saveProductApprovals(approvals)
      this.actionLedger.record({
        platform: 'meituan',
        actionId: 'discount.join.write',
        target: { storeId: approval.storeId, activityId: approval.activityId, skuId: approval.skuId },
        before: { price: approval.beforePrice },
        after: { expectedPrice: approval.expectedPrice },
        inverse: null,
        verifyPrimary: 'discount.activity.read',
        verdict: approval.status,
        evidence: { approvalId, response, payload, parentActivityId, cleanup },
        changeId: '',
      })
      throw new UserError('创建返回成功但读回未发现活动 SKU')
    }
    approval.status = 'approved'
    approval.approvedAt = now()
    approval.parentActivityId = parentActivityId
    approval.itemActivityId = String(readback.activityId || '')
    approval.readback = { activityId: readback.activityId, skuId: readback.skuId, expectedPrice: readback.expectedPrice, status: readback.status, startAt: readback.startAt, endAt: readback.endAt }
    await this.saveProductApprovals(approvals)
    this.actionLedger.record({
      platform: 'meituan',
      actionId: 'discount.join.write',
      target: { storeId: approval.storeId, activityId: approval.activityId, skuId: approval.skuId },
      before: { price: approval.beforePrice },
      after: { expectedPrice: readback.expectedPrice, itemActivityId: readback.activityId, parentActivityId },
      inverse: { action: 'discount.join.rollback', storeId: approval.storeId, activityId: readback.activityId, skuId: approval.skuId },
      verifyPrimary: 'discount.activity.read',
      verdict: 'approved',
      evidence: { approvalId, payload, response, readback: approval.readback },
      changeId: approval.id,
    })
    return { ok: true, approval, payload, response, parentActivityId, itemActivityId: readback.activityId, readback }
  }

  async discountJoinReadback(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const activityId = String(input.activityId || '').trim()
    const skuId = Number(input.skuId) || 0
    if (!storeId || !activityId || !skuId) throw new UserError('storeId、activityId、skuId 必填')
    const discounts = await this.queryStoreDiscounts(storeId)
    const row = (discounts.rows || []).find((item) => Number(item.skuId) === skuId && String(item.activityId) === activityId && item.status === '进行中')
    return { storeId, activityId, skuId, verified: Boolean(row), row: row || null, checkedAt: now() }
  }

  async discountJoinRollback(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const contract = await this.loadActivityJoinContract()
    const allowedWritable = this.isTestStore(storeId) || (Array.isArray(contract.grayStoreIds) && contract.grayStoreIds.includes(storeId))
    if (!allowedWritable) throw new UserError('门店不在活动写入白名单：' + storeId)
    const skuId = Number(input.skuId) || 0
    const activityId = String(input.activityId || '').trim()
    if (!storeId || !skuId || !activityId) throw new UserError('storeId、activityId、skuId 必填')
    if (input.confirm !== true) throw new UserError('回滚必须显式 confirm=true')
    const store = this.findStore(storeId)
    const session = this.sessionFor(storeId)
    if (!store || session.state !== 'running') throw new UserError('门店未运行，不能回滚活动')
    const payload = { actType: 17, itemActList: [{ id: Number(activityId), poiId: Number(store.platformStoreId), skuId }] }
    const expression = `(async () => {
      const res = await fetch('/sg/business/item/activity/batch/offline?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: ${JSON.stringify(JSON.stringify(payload))}
      });
      let json = null; try { json = await res.json(); } catch (error) { json = { parseError: String(error) }; }
      return { status: res.status, json };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
    const response = result?.result?.value || {}
    if (Number(response?.json?.code) !== 0) throw new UserError('平台下线失败：' + (response?.json?.message || response?.json?.msg || response.status))
    let verifiedGone = false
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await sleep(1000)
      const discounts = await this.queryStoreDiscounts(storeId)
      const row = (discounts.rows || []).find((item) => Number(item.skuId) === skuId && String(item.activityId) === activityId && item.status === '进行中')
      if (!row) { verifiedGone = true; break }
    }
    this.actionLedger.record({
      platform: 'meituan',
      actionId: 'discount.join.rollback',
      target: { storeId, activityId, skuId },
      before: { attached: true },
      after: { attached: false },
      inverse: null,
      verifyPrimary: 'discount.activity.read',
      verdict: verifiedGone ? 'rolled_back' : 'rollback_unverified',
      evidence: { payload, response, verifiedGone },
      changeId: '',
    })
    if (!verifiedGone) throw new UserError('平台下线成功但读回仍发现活动 SKU')
    return { ok: true, storeId, activityId, skuId, response, verifiedGone }
  }

  async discountOfflinePreview(input = {}) {
    const storeId = String(input.storeId || '').trim()
    this.assertTestStore(storeId)
    const skuId = Number(input.skuId) || 0
    const activityId = String(input.activityId || '').trim()
    if (!storeId || !skuId || !activityId) throw new UserError('storeId、activityId、skuId 必填')
    const store = this.findStore(storeId)
    const platformActivityId = activityId.includes(':') ? activityId.split(':').slice(1).join(':') : activityId
    const links = this.discountStore.listSkuLinks(storeId, [skuId])
    const link = links.find(item => String(item.activityId) === activityId)
    const blockers = []
    if (!link) blockers.push('LINK_NOT_FOUND')
    if (link && link.observedState !== 'attached') blockers.push('NOT_OBSERVED_ATTACHED')
    if (!store?.platformStoreId) blockers.push('PLATFORM_STORE_ID_MISSING')
    return {
      storeId, skuId, activityId, platformActivityId,
      activityName: link?.activityName || '',
      expectedPrice: link?.expectedPrice || 0,
      desiredState: link?.desiredState || 'unknown',
      observedState: link?.observedState || 'unknown',
      blockers,
      executable: blockers.length === 0,
      requiresConfirmation: true,
      payload: { actType: 17, itemActList: [{ id: Number(platformActivityId), poiId: Number(store?.platformStoreId || 0), skuId }] },
    }
  }

  async discountOfflineApply(input = {}) {
    const preview = await this.discountOfflinePreview(input)
    if (input.confirm !== true) throw new UserError('活动下线必须显式 confirm=true')
    if (!preview.executable) throw new UserError('活动下线不可执行：' + preview.blockers.join('、'))
    const session = this.sessionFor(preview.storeId)
    if (session.state !== 'running') throw new UserError('门店未运行，不能下线活动')
    const expression = `(async () => {
      const res = await fetch('/sg/business/item/activity/batch/offline?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: ${JSON.stringify(JSON.stringify(preview.payload))}
      });
      let json = null; try { json = await res.json(); } catch {}
      return { status: res.status, json };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 30000 })
    const response = result?.result?.value || {}
    const code = Number(response?.json?.code)
    if (code !== 0) throw new UserError('平台下线失败：' + (response?.json?.msg || response?.json?.message || response.status))
    const updated = this.discountStore.markDetached(preview.activityId, preview.storeId, preview.skuId)
    return { ok: true, preview, response, link: updated }
  }

  async productActivityGapScan(input = {}) {
    const wanted = Array.isArray(input.stores) ? input.stores.map(String).filter(Boolean) : []
    const targets = wanted.length ? (this.stores || []).filter((store) => wanted.includes(store.id)) : (this.stores || [])
    const tagId = Number(input.tagId) || 0
    const includeZeroStock = input.includeZeroStock === true
    const includeOffShelf = input.includeOffShelf === true
    const includeHistory = input.includeHistory !== false
    const priceMin = Number.isFinite(Number(input.priceMin)) ? Number(input.priceMin) : 0
    const priceMax = Number.isFinite(Number(input.priceMax)) ? Number(input.priceMax) : 0
    const startStores = input.startStores === true
    const stores = []
    for (const target of targets) {
      const storeId = target.id
      const entry = { storeId, storeName: target.name || storeId, platformStoreId: target.platformStoreId || '', status: 'ok', error: '', products: 0, onSale: 0, covered: 0, gaps: 0, coverageRate: 0, activityRows: 0, rows: [] }
      try {
        let session = this.sessionFor(storeId)
        if (session.state !== 'running') {
          if (!startStores) throw new UserError('门店未运行，请先启动门店或使用 startStores=true')
          await this.startStore(storeId)
          session = this.sessionFor(storeId)
        }
        const products = this.productStore.listSkus({ storeId, tagId: tagId || undefined, limit: 5000 }) || []
        let discounts = await this.queryStoreDiscounts(storeId)
        for (let attempt = 0; attempt < 4 && (discounts.status !== 'ok' || !Array.isArray(discounts.rows) || discounts.rows.length === 0); attempt += 1) {
          await sleep(1500)
          discounts = await this.queryStoreDiscounts(storeId)
        }
        if (discounts.status !== 'ok' || !Array.isArray(discounts.rows) || discounts.rows.length === 0) {
          entry.warnings = entry.warnings || []
          entry.warnings.push('活动数据为空或未就绪：' + (discounts.error || discounts.status || 'unknown'))
        }
        const activityRows = Array.isArray(discounts.rows) ? discounts.rows : []
        const nowAt = Date.now()
        const history = includeHistory ? await this.queryStoreActivityHistory(storeId) : { status: 'skipped', rows: [] }
        if (includeHistory && history.status !== 'ok') {
          entry.warnings = entry.warnings || []
          entry.warnings.push('活动历史未取到：' + (history.error || history.status || 'unknown'))
        }
        const historyRows = Array.isArray(history.rows) ? history.rows : []
        const historyBySku = new Map()
        const historyBySpu = new Map()
        for (const item of historyRows) {
          if (item.skuId) {
            if (!historyBySku.has(item.skuId)) historyBySku.set(item.skuId, [])
            historyBySku.get(item.skuId).push(item)
          }
          if (item.spuId) {
            if (!historyBySpu.has(item.spuId)) historyBySpu.set(item.spuId, [])
            historyBySpu.get(item.spuId).push(item)
          }
        }
        const activeBySku = new Map()
        const activeBySpu = new Map()
        const activeActivities = []
        for (const activity of activityRows) {
          const start = Number(activity.startAt) || 0
          const end = Number(activity.endAt) || 0
          const active = activity.status === '进行中' && (!start || start <= nowAt) && (!end || end >= nowAt)
          if (!active) continue
          activeActivities.push(activity)
          if (activity.skuId) {
            if (!activeBySku.has(activity.skuId)) activeBySku.set(activity.skuId, [])
            activeBySku.get(activity.skuId).push(activity)
          }
          if (activity.spuId) {
            if (!activeBySpu.has(activity.spuId)) activeBySpu.set(activity.spuId, [])
            activeBySpu.get(activity.spuId).push(activity)
          }
        }
        const tagName = tagId ? (this.productStore.listTags(storeId).find((tag) => Number(tag.id) === tagId)?.name || '') : ''
        for (const product of products) {
          const price = Number(product.price) || 0
          const stock = Number(product.stock) || 0
          const sellStatus = Number(product.sellStatus) || 0
          entry.products += 1
          if (!includeOffShelf && sellStatus !== 0) continue
          if (!includeZeroStock && stock <= 0) continue
          if (priceMin > 0 && price < priceMin) continue
          if (priceMax > 0 && price > priceMax) continue
          if (price <= 0) continue
          entry.onSale += 1
          const skuActivities = activeBySku.get(product.skuId) || []
          const spuActivities = activeBySpu.get(product.spuId) || []
          if (skuActivities.length > 0 || spuActivities.length > 0) {
            entry.covered += 1
            continue
          }
          entry.gaps += 1
          const historyForGap = (historyBySku.get(product.skuId) || []).concat(historyBySpu.get(product.spuId) || [])
          let gapType = 'never_activity'
          let lastActivityAt = 0
          if (historyForGap.length > 0) {
            const ends = historyForGap.map((item) => Number(item.endAt) || 0).filter(Boolean)
            const starts = historyForGap.map((item) => Number(item.startAt) || 0).filter(Boolean)
            lastActivityAt = ends.length ? Math.max(...ends) : 0
            if (ends.some((end) => end < nowAt)) gapType = 'expired'
            else if (starts.some((start) => start > nowAt)) gapType = 'scheduled'
            else gapType = 'inactive'
          }
          entry.rows.push({
            storeId,
            storeName: entry.storeName,
            platformStoreId: entry.platformStoreId,
            spuId: product.spuId,
            skuId: product.skuId,
            code: product.code || '',
            name: product.name || '',
            spec: product.spec || '',
            category: product.category || '',
            tagId,
            tagName,
            price,
            stock,
            sellStatus,
            gapType,
            activeActivities: 0,
            historyActivities: historyForGap.length,
            lastActivityAt,
          })
        }
        entry.activityRows = activeActivities.length
        entry.historyRows = historyRows.length
        entry.activities = (() => {
          const map = new Map()
          for (const activity of activeActivities) {
            if (!map.has(activity.activityId)) {
              map.set(activity.activityId, {
                activityId: activity.activityId,
                name: activity.productName || activity.activityId,
                discount: activity.discount,
                discountLabel: activity.discountLabel,
                startAt: activity.startAt,
                endAt: activity.endAt,
                status: activity.status,
                skuCount: 0,
              })
            }
            map.get(activity.activityId).skuCount += 1
          }
          return [...map.values()]
        })()
        entry.coverageRate = entry.onSale ? Number(((entry.covered / entry.onSale) * 100).toFixed(1)) : 0
        entry.rows.sort((a, b) => b.price - a.price || b.stock - a.stock)
      } catch (error) {
        entry.status = 'error'
        entry.error = error instanceof Error ? error.message : String(error)
      }
      stores.push(entry)
    }
    const totals = stores.reduce((sum, entry) => ({
      stores: sum.stores + 1,
      products: sum.products + entry.products,
      onSale: sum.onSale + entry.onSale,
      covered: sum.covered + entry.covered,
      gaps: sum.gaps + entry.gaps,
      activityRows: sum.activityRows + entry.activityRows,
      historyRows: sum.historyRows + (entry.historyRows || 0),
    }), { stores: 0, products: 0, onSale: 0, covered: 0, gaps: 0, activityRows: 0, historyRows: 0 })
    totals.coverageRate = totals.onSale ? Number(((totals.covered / totals.onSale) * 100).toFixed(1)) : 0
    return {
      scannedAt: now(),
      tagId,
      tagName: stores.map((entry) => entry.rows[0]?.tagName || '').find(Boolean) || '',
      totals,
      stores,
      activities: stores.flatMap((entry) => entry.activities || []),
      rows: stores.flatMap((entry) => entry.rows),
    }
  }

  async productActivityGapJoinPreview(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const activityId = String(input.activityId || '').trim()
    const skuIds = Array.isArray(input.skuIds) ? input.skuIds.map(Number).filter(Boolean) : []
    if (!storeId || !activityId || skuIds.length === 0) throw new UserError('storeId、activityId、skuIds 必填')
    const store = this.findStore(storeId)
    if (!store) throw new UserError('门店不存在')
    const discounts = await this.queryStoreDiscounts(storeId)
    const activityRows = (discounts.rows || []).filter((row) => String(row.activityId) === activityId && row.status === '进行中')
    if (activityRows.length === 0) throw new UserError('活动不存在或不是进行中')
    const activity = activityRows[0]
    const products = this.productStore.listSkus({ storeId, limit: 5000 }) || []
    const productMap = new Map(products.map((product) => [Number(product.skuId), product]))
    const coveredSku = new Map()
    for (const row of discounts.rows || []) {
      if (row.status !== '进行中') continue
      if (!coveredSku.has(Number(row.skuId))) coveredSku.set(Number(row.skuId), [])
      coveredSku.get(Number(row.skuId)).push(row)
    }
    const items = []
    const blockers = []
    for (const skuId of skuIds) {
      const product = productMap.get(skuId)
      if (!product) {
        blockers.push({ skuId, code: 'SKU_NOT_FOUND', message: '商品不存在' })
        continue
      }
      if (Number(product.sellStatus) !== 0) {
        blockers.push({ skuId, code: 'NOT_ON_SALE', message: '商品不在售' })
        continue
      }
      if (Number(product.price) <= 0) {
        blockers.push({ skuId, code: 'INVALID_PRICE', message: '商品价格无效' })
        continue
      }
      const existing = coveredSku.get(skuId) || []
      if (existing.some((row) => String(row.activityId) === activityId)) {
        blockers.push({ skuId, code: 'ALREADY_IN_ACTIVITY', message: '已在目标活动中' })
        continue
      }
      if (existing.length > 0) {
        blockers.push({ skuId, code: 'HAS_OTHER_ACTIVITY', message: '已有其他进行中活动：' + existing.map((row) => row.activityId).join(',') })
        continue
      }
      const discountValue = Number(activity.discount) || 0
      const expectedPrice = discountValue > 0 ? Math.round(Number(product.price) * discountValue) / 10 : 0
      items.push({
        skuId,
        spuId: product.spuId,
        code: product.code || '',
        name: product.name || '',
        originalPrice: Number(product.price) || 0,
        expectedPrice,
        discount: discountValue,
        discountLabel: activity.discountLabel || '',
        stock: Number(product.stock) || 0,
      })
    }
    return {
      dryRun: true,
      platformWrite: false,
      storeId,
      activity: {
        activityId: activity.activityId,
        name: activity.productName || activity.activityId,
        discount: activity.discount,
        discountLabel: activity.discountLabel,
        startAt: activity.startAt,
        endAt: activity.endAt,
        status: activity.status,
      },
      items,
      blockers,
      warnings: [
        '仅按活动折扣率估算，不代表平台允许该 SKU 加入该活动',
        '未调用平台加入活动接口',
      ],
    }
  }

  async productDiscountsAggregate(input = {}) {
    const wanted = Array.isArray(input.storeIds) ? input.storeIds.filter(Boolean).map(String) : []
    const stores = wanted.length ? (this.stores || []).filter(store => wanted.includes(store.id)) : (this.stores || [])
    const results = await Promise.all(stores.map(store => this.queryStoreDiscounts(store.id).catch(error => ({ storeId: store.id, storeName: store.name, status: 'error', error: error instanceof Error ? error.message : String(error), rows: [] }))))
    const rows = results.flatMap(result => result.rows || [])
    const metaMap = new Map((this.productStore?.listSkus({ limit: 5000 }) || []).map(item => [`${item.storeId}:${item.skuId}`, item]))
    for (const row of rows) {
      const meta = metaMap.get(`${row.storeId}:${row.skuId}`)
      if (meta) {
        row.category = String(meta.category || '').trim()
        if (!row.spec) row.spec = String(meta.spec || '').trim()
      }
      if (!row.category) row.category = '未分类'
    }
    const historyStats = await this.recordDiscountHistory(rows)
    try { this.discountStore.captureRows(rows) } catch (error) { log('discount capture failed', error) }
    const effectMap = await this.loadDiscountEffects()
    for (const row of rows) {
      Object.assign(row, historyStats.get(`${row.storeId}:${row.skuId}:${row.activityId}`) || {})
      const effect = effectMap.get(`${row.storeId}:${row.skuId}:${row.activityId}`) || effectMap.get(`${row.storeId}:${row.skuId}:`)
      if (effect) {
        row.orders = Number(effect.orders) || 0
        row.gmv = Number(effect.gmv) || 0
        row.discountCost = Number(effect.discountCost) || 0
        row.roi = Number(effect.roi) || 0
        row.effectAvailable = true
      }
    }
    const runningCount = results.filter(result => result.status === 'ok').length
    const byStore = results.map(result => ({ storeId: result.storeId, storeName: result.storeName, status: result.status, error: result.error || '', count: result.rows?.length || 0, rows: result.rows || [] }))
    const byProduct = new Map()
    for (const row of rows) {
      const key = row.productName
      if (!byProduct.has(key)) byProduct.set(key, { productName: key, skuIds: new Set(), rows: [] })
      byProduct.get(key).skuIds.add(row.skuId)
      byProduct.get(key).rows.push(row)
    }
    const products = [...byProduct.values()].map(item => {
      const prices = item.rows.map(row => row.expectedPrice).filter(price => price > 0)
      const minPrice = prices.length ? Math.min(...prices) : 0
      const maxPrice = prices.length ? Math.max(...prices) : 0
      const lowest = item.rows.find(row => row.expectedPrice === minPrice)
      const highestDiscount = [...item.rows].sort((a, b) => a.expectedPrice - b.expectedPrice)[0]
      const storeCount = new Set(item.rows.map(row => row.storeId)).size
      return {
        productName: item.productName, skuIds: [...item.skuIds], storeCount,
        minExpectedPrice: Math.round(minPrice * 100) / 100,
        maxExpectedPrice: Math.round(maxPrice * 100) / 100,
        avgExpectedPrice: prices.length ? Math.round((prices.reduce((sum, price) => sum + price, 0) / prices.length) * 100) / 100 : 0,
        priceSpread: Math.round((maxPrice - minPrice) * 100) / 100,
        bestPriceStore: lowest?.storeName || '',
        discountConsistency: new Set(item.rows.map(row => row.discountLabel)).size <= 1,
        missingStoreCount: Math.max(0, runningCount - storeCount),
        historyCount: Math.max(0, ...item.rows.map(row => Number(row.historyCount) || 0)),
        priceChangeCount: item.rows.filter(row => Number(row.priceChange) !== 0).length,
        firstSeenAt: Math.min(...item.rows.map(row => Number(row.firstSeenAt) || now())),
        rows: item.rows.sort((a, b) => a.storeName.localeCompare(b.storeName, 'zh-CN')),
      }
    }).sort((a, b) => b.storeCount - a.storeCount || a.productName.localeCompare(b.productName, 'zh-CN'))
    return { fetchedAt: now(), storeCount: stores.length, runningCount, rowCount: rows.length, effectAvailable: rows.some(row => row.effectAvailable), byStore, products }
  }

  discountCity(store) {
    const text = [store?.name, store?.address, store?.remark].filter(Boolean).join(' ')
    const match = text.match(/(广州|佛山|深圳|东莞|珠海|中山|惠州|清远|江门|肇庆|汕头|北京|上海|杭州|成都|武汉|南京|苏州|重庆|天津)/)
    return match ? match[1] : '未标注'
  }

  async loadDiscountHistory() {
    try { const raw = JSON.parse(await fsp.readFile(this.discountHistoryFile, 'utf8')); return { version: 1, snapshots: Array.isArray(raw?.snapshots) ? raw.snapshots : [] } } catch { return { version: 1, snapshots: [] } }
  }

  async recordDiscountHistory(rows) {
    const history = await this.loadDiscountHistory()
    const last = history.snapshots[history.snapshots.length - 1]
    const compact = rows.map(row => ({ storeId: row.storeId, skuId: row.skuId, activityId: row.activityId, expectedPrice: row.expectedPrice, originalPrice: row.originalPrice, discountLabel: row.discountLabel, at: row.startAt, status: row.status }))
    if (!last || now() - last.at > 60000) history.snapshots.push({ at: now(), rows: compact })
    const snapshots = history.snapshots.slice(-120)
    const previous = new Map()
    for (const snapshot of snapshots) for (const row of snapshot.rows || []) previous.set(`${row.storeId}:${row.skuId}:${row.activityId}`, row)
    const stats = new Map()
    for (const row of rows) {
      const key = `${row.storeId}:${row.skuId}:${row.activityId}`
      let before = null
      for (const snapshot of snapshots) {
        const hit = (snapshot.rows || []).find(item => `${item.storeId}:${item.skuId}:${item.activityId}` === key)
        if (hit && hit.expectedPrice !== row.expectedPrice) before = hit
      }
      const occurrences = snapshots.filter(snapshot => (snapshot.rows || []).some(item => `${item.storeId}:${item.skuId}:${item.activityId}` === key)).length
      stats.set(key, { previousExpectedPrice: before?.expectedPrice ?? null, priceChange: before ? Math.round((row.expectedPrice - before.expectedPrice) * 100) / 100 : 0, priceChangePct: before && before.expectedPrice ? Math.round(((row.expectedPrice - before.expectedPrice) / before.expectedPrice) * 1000) / 10 : 0, historyCount: occurrences, firstSeenAt: snapshots.find(snapshot => (snapshot.rows || []).some(item => `${item.storeId}:${item.skuId}:${item.activityId}` === key))?.at || now() })
    }
    await fsp.writeFile(this.discountHistoryFile, JSON.stringify({ version: 1, snapshots }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return stats
  }

  async loadDiscountEffects() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.discountEffectFile, 'utf8'))
      const effects = new Map()
      for (const item of Array.isArray(raw?.effects) ? raw.effects : []) {
        effects.set(`${item.storeId}:${item.skuId}:${item.activityId || ''}`, item)
      }
      return effects
    } catch { return new Map() }
  }

  async clickTextInPage(session, text) {
    const expression = `(() => {
      for (const el of Array.from(document.querySelectorAll('button,span,a,div'))) {
        if (String(el.textContent || '').trim() !== ${JSON.stringify(text)}) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        let node = el;
        while (node) {
          const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
          if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
          if (typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click' }; }
          node = node.parentElement;
        }
      }
      return { clicked: false };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
    return result?.result?.value || { clicked: false }
  }

  parsePromotionMetrics(homeText, planText) {
    const home = String(homeText || '')
    const plan = String(planText || '')
    const number = value => Number(String(value || '').replace(/,/g, '')) || 0
    const balance = number((home.match(/账户余额\s*([\d,.]+)\s*元现金/) || [])[1])
    const parsedSpend = number((home.match(/推广花费[^\d]{0,40}([\d,.]+)/) || [])[1])
    const sectionIndex = plan.indexOf('省心推模式')
    const section = sectionIndex >= 0 ? plan.slice(sectionIndex, sectionIndex + 900) : plan
    const budgetMatch = section.match(/每日预算[\s\S]{0,100}?(?:预算已耗尽|已消耗\d+%)[\s\S]{0,30}?([\d,.]+)\s*元/) || section.match(/每日预算[\s\S]{0,120}?([\d,.]+)\s*元/)
    const dailyBudget = number(budgetMatch?.[1])
    const usedPercentMatch = section.match(/已消耗(\d+)%/)
    const platformUsedPercent = section.includes('预算已耗尽') ? 100 : usedPercentMatch ? Number(usedPercentMatch[1]) : null
    const computedSpend = dailyBudget > 0 && platformUsedPercent !== null ? Math.round((dailyBudget * platformUsedPercent / 100) * 100) / 100 : 0
    const todaySpend = parsedSpend || computedSpend
    const usedPercent = platformUsedPercent ?? (dailyBudget > 0 ? Math.round((todaySpend / dailyBudget) * 1000) / 10 : null)
    const remainingDaily = dailyBudget > 0 ? Math.round((dailyBudget - todaySpend) * 100) / 100 : null
    const autoRecharge = /自动充值已开启/.test(home) ? '已开启' : /自动充值未开启/.test(home) ? '未开启' : '未知'
    const autoRule = (home.match(/余额不足\s*(\d+)\s*元时充值\s*(\d+)\s*元/) || [])
    const merged = home + '\n' + plan
    return {
      availableBalance: balance,
      todaySpend,
      todaySpendSource: parsedSpend ? 'home' : 'budget-usage-fallback',
      totalFunds: Math.round((balance + todaySpend) * 100) / 100,
      dailyBudget,
      remainingDaily,
      usedPercent,
      platformUsedPercent,
      autoRecharge,
      autoRechargeRule: autoRule.length ? `余额低于 ${autoRule[1]} 元时充值 ${autoRule[2]} 元` : '',
      status: section.includes('预算已耗尽') ? '预算耗尽' : /推广进行中/.test(merged) ? '进行中' : '未知',
      balanceSource: 'home',
      budgetSource: 'onestop',
    }
  }

  async readPromotionBudget(storeId, options = {}) {
    const startedAt = now()
    const session = await this.ensureSessionCdp(storeId)
    if (session.state !== 'running') throw new UserError('门店未运行，请先启动门店')
    const originalUrl = session.currentUrl || ''
    const keepPage = options.keepPage === true
    try {
      let homeText = ''
      let planText = ''
      let hash = ''
      const current = String(session.currentUrl || '')
      if (current.includes('waimaieapp.meituan.com/ad/') && current.includes('#/index')) {
        hash = current
        homeText = String((await session.cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true, timeout: 30000 }))?.result?.value || '')
      } else {
        await session.navigate('https://shangoue.meituan.com/')
        await new Promise(resolve => setTimeout(resolve, 2500))
        const click = await this.clickTextInPage(session, '门店推广')
        if (!click.clicked) throw new UserError('没有找到“门店推广”入口')
        await new Promise(resolve => setTimeout(resolve, 6000))
        const hashResult = await session.cdp.send('Runtime.evaluate', { expression: `(() => { const h = location.hash || ''; return h.startsWith('#https://') ? h.slice(1) : '' })()`, returnByValue: true, timeout: 30000 })
        hash = String(hashResult?.result?.value || '')
        if (!hash) throw new UserError('推广页地址未生成')
        await session.navigate(hash)
        await new Promise(resolve => setTimeout(resolve, 8000))
        homeText = String((await session.cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true, timeout: 30000 }))?.result?.value || '')
      }
      const clickPlan = await this.clickTextInPage(session, '一站式推广')
      if (clickPlan.clicked) {
        await new Promise(resolve => setTimeout(resolve, 7000))
        planText = String((await session.cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true, timeout: 30000 }))?.result?.value || '')
      }
      const metrics = this.parsePromotionMetrics(homeText, planText)
      return { storeId, storeName: session.store?.name || storeId, account: session.store?.account?.loginName || '', platformStoreId: session.store?.platformStoreId || '', ...metrics, readAt: now(), durationMs: now() - startedAt, error: '' }
    } finally {
      if (!keepPage && originalUrl && originalUrl !== session.currentUrl) {
        try { await session.navigate(originalUrl) } catch {}
      }
    }
  }

  async loadPromotionHistory() {
    try { const raw = JSON.parse(await fsp.readFile(this.promotionBudgetFile, 'utf8')); return Array.isArray(raw?.snapshots) ? raw.snapshots : [] } catch { return [] }
  }

  async recordPromotionBudgets(stores) {
    const snapshots = await this.loadPromotionHistory()
    snapshots.push({ at: now(), stores })
    await fsp.writeFile(this.promotionBudgetFile, JSON.stringify({ version: 1, snapshots: snapshots.slice(-200) }, null, 2), { encoding: 'utf8', mode: 0o600 })
    const alerts = await this.listAlerts(200)
    const day = new Date(now()).toISOString().slice(0, 10)
    for (const store of stores) {
      if (store.error) continue
      const usageKey = `${store.storeId}:${day}:usage`
      if (Number(store.usedPercent) >= 80 && !alerts.some(alert => alert.context?.promotionKey === usageKey)) {
        await this.raiseAlert({ level: 'warning', code: 'PROMOTION_BUDGET_USAGE_HIGH', message: store.storeName + ' 今日推广预算已使用 ' + store.usedPercent + '%，剩余 ' + (store.remainingDaily ?? '未知') + ' 元', suggestion: '建议将日预算 +100 元，避免高峰期断推流', action: { kind: 'promotion.budget.adjust', storeId: store.storeId, mode: 'add', amount: 100, label: '日预算 +100' }, context: { storeId: store.storeId, promotionKey: usageKey, usedPercent: store.usedPercent } })
      }
      const balanceKey = `${store.storeId}:${day}:balance`
      if (Number(store.availableBalance) < 100 && !alerts.some(alert => alert.context?.promotionKey === balanceKey)) {
        await this.raiseAlert({ level: 'warning', code: 'PROMOTION_BALANCE_LOW', message: store.storeName + ' 推广可用余额低于 100 元：' + store.availableBalance + ' 元', suggestion: '建议充值，或评估是否调整日预算', action: null, context: { storeId: store.storeId, promotionKey: balanceKey, availableBalance: store.availableBalance } })
      }
      const exhaustKey = `${store.storeId}:${day}:exhaust`
      if (store.willExhaustToday && (store.depletionRisk === 'high' || store.depletionRisk === 'medium') && !alerts.some(alert => alert.context?.promotionKey === exhaustKey)) {
        await this.raiseAlert({ level: store.depletionRisk === 'high' ? 'error' : 'warning', code: 'PROMOTION_EXHAUST_RISK', message: store.storeName + ' 预计 ' + store.predictedExhaustLabel + ' 断推流，剩余 ' + (store.remainingDaily ?? '未知') + ' 元', suggestion: '建议提前将日预算 +100 元，避免高峰断推流', action: { kind: 'promotion.budget.adjust', storeId: store.storeId, mode: 'add', amount: 100, label: '日预算 +100' }, context: { storeId: store.storeId, promotionKey: exhaustKey, predictedExhaustAt: store.predictedExhaustAt } })
      }
    }
    return { snapshots: snapshots.length }
  }

  async promotionBudgetHistory(storeId = '') {
    const snapshots = await this.loadPromotionHistory()
    return { snapshots: snapshots.slice(-100).map(snapshot => ({ ...snapshot, stores: (snapshot.stores || []).filter(store => !storeId || store.storeId === storeId) })) }
  }

  async openPromotionPlanPage(session) {
    await session.navigate('https://shangoue.meituan.com/')
    const homeReady = await this.waitForPageText(session, '商家首页', 15000)
    if (!homeReady.ready) throw new UserError('商家首页未就绪')
    const menu = await this.clickTextInPage(session, '门店推广')
    if (!menu.clicked) throw new UserError('没有找到“门店推广”入口')
    let hash = ''
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      const result = await session.cdp.send('Runtime.evaluate', { expression: `(() => { const h = location.hash || ''; return h.startsWith('#https://') ? h.slice(1) : '' })()`, returnByValue: true, timeout: 5000 })
      hash = String(result?.result?.value || '')
      if (hash) break
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (!hash) throw new UserError('推广页地址未生成')
    await session.navigate(hash)
    const promotionReady = await this.waitForPageText(session, '推广首页', 25000)
    if (!promotionReady.ready) throw new UserError('推广首页未就绪')
    const plan = await this.clickTextInPage(session, '一站式推广')
    if (!plan.clicked) {
      const planUrl = hash.split('#')[0] + '#/subapp/isomor_sg_onestop/pages/onestop/index'
      await session.navigate(planUrl)
    }
    const planReady = await this.waitForPageText(session, '省心推模式', 25000)
    if (!planReady.ready) throw new UserError('一站式推广页未就绪')
    return session
  }

  async applyPromotionBudget(storeId, target) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('门店未运行，请先启动门店')
    const originalUrl = session.currentUrl || ''
    try {
      await this.openPromotionPlanPage(session)
      const openBudget = await session.cdp.send('Runtime.evaluate', { expression: `(() => {
        const el = document.querySelector('.daily-budget-right-new') || document.querySelector('.daily-budget-arrow');
        if (!el) return { clicked: false };
        let node = el;
        while (node) {
          const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
          if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
          if (typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click' }; }
          node = node.parentElement;
        }
        return { clicked: false };
      })()`, returnByValue: true, timeout: 30000 })
      if (!openBudget?.result?.value?.clicked) throw new UserError('没有找到每日预算调整入口')
      await new Promise(resolve => setTimeout(resolve, 1800))
      const fill = await session.cdp.send('Runtime.evaluate', { expression: `(() => {
        const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0);
        if (!input) return { filled: false };
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(String(target))});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return { filled: true, value: input.value };
      })()`, returnByValue: true, timeout: 30000 })
      if (!fill?.result?.value?.filled) throw new UserError('没有找到每日预算输入框')
      await new Promise(resolve => setTimeout(resolve, 500))
      const update = await this.clickTextInPage(session, '立即更新')
      if (!update.clicked) throw new UserError('没有找到“立即更新”按钮')
      await new Promise(resolve => setTimeout(resolve, 7000))
      const text = String((await session.cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true, timeout: 30000 }))?.result?.value || '')
      const metrics = this.parsePromotionMetrics('', text)
      return { target, metrics, verified: Number(metrics.dailyBudget) === Number(target) && metrics.status !== '预算耗尽', evidence: text.slice(0, 500) }
    } finally {
      if (originalUrl && originalUrl !== session.currentUrl) {
        try { await session.navigate(originalUrl) } catch {}
      }
    }
  }

  async adjustPromotionBudget(input = {}) {
    await this.assertWritesAllowed()
    const storeId = String(input.storeId || '').trim()
    if (!storeId) throw new UserError('storeId 必填')
    await this.assertCapability('promotion.budget.adjust', { mode: 'financial', storeIds: [storeId] })
    if (this.promotionLocks.get(storeId)) throw new UserError('该门店已有预算操作进行中，请稍后重试')
    this.promotionLocks.set(storeId, now())
    try {
      await this.ensureSessionCdp(storeId)
      const operationId = String(input.operationId || '').trim()
      if (operationId) {
        const prior = (await this.loadPromotionAdjustments()).find(item => item.operationId === operationId)
        if (prior?.verified) return { preview: false, requiresConfirmation: false, alreadyApplied: true, operationId, adjustment: prior, before: { dailyBudget: prior.before }, after: { dailyBudget: prior.target }, verified: true, message: '该操作已成功执行，未重复写入' }
      }
      let preflight = await this.promotionPreflight(storeId)
      if (!preflight.ok && (preflight.code === 'CDP_CLOSED' || preflight.code === 'CDP_TIMEOUT')) {
        const session = this.sessionFor(storeId)
        try { await session.stop() } catch {}
        await new Promise(resolve => setTimeout(resolve, 1500))
        try { await session.launch() } catch {}
        await new Promise(resolve => setTimeout(resolve, 6000))
        preflight = await this.promotionPreflight(storeId)
      }
      if (!preflight.ok) throw new UserError('推广页面预检失败：' + preflight.message + '（' + preflight.code + '）')
      const mode = input.mode === 'set' ? 'set' : 'add'
      const amount = Number(input.amount)
      if (!Number.isFinite(amount) || amount <= 0) throw new UserError('调整金额必须大于 0')
      if (!Number.isInteger(amount)) throw new UserError('调整金额必须是整数')
      const current = await this.readPromotionBudget(storeId)
      if (!current.dailyBudget) throw new UserError('当前日预算读取失败，不能调整')
      if (input.expectedBefore !== undefined && Number(input.expectedBefore) !== Number(current.dailyBudget)) throw new UserError('当前日预算已变化：预期 ' + input.expectedBefore + '，实际 ' + current.dailyBudget + '，请重新预览')
      const target = mode === 'add' ? Math.round(current.dailyBudget + amount) : Math.round(amount)
      if (target < 50) throw new UserError('日预算不能低于 50 元')
      if (target === current.dailyBudget) return { preview: true, requiresConfirmation: false, alreadyApplied: true, current, target, message: '目标预算与当前一致，无需写入' }
      if (input.confirm === true && !input.jobId) throw new UserError('预算写入必须通过异步 job 执行，禁止同步直写')
      if (input.confirm !== true) {
        return { preview: true, requiresConfirmation: true, storeId, storeName: current.storeName, mode, amount, current: { dailyBudget: current.dailyBudget, todaySpend: current.todaySpend, usedPercent: current.usedPercent, remainingDaily: current.remainingDaily }, target, delta: Math.round((target - current.dailyBudget) * 100) / 100, message: '确认后才会写入平台' }
      }
      const write = await this.applyPromotionBudget(storeId, target)
      const record = { ...current, dailyBudget: write.verified ? target : write.metrics.dailyBudget, todaySpend: write.metrics.todaySpend || current.todaySpend, usedPercent: write.metrics.usedPercent, remainingDaily: write.verified ? Math.round((target - (write.metrics.todaySpend || current.todaySpend)) * 100) / 100 : current.remainingDaily, status: write.metrics.status, readAt: now(), error: '' }
      await this.recordPromotionBudgets([record])
      const adjustment = await this.recordPromotionAdjustment({ storeId, storeName: current.storeName, mode, amount, before: current.dailyBudget, target, verified: write.verified, error: write.verified ? '' : 'readback-mismatch', evidence: write.evidence, operationId: operationId || '', jobId: String(input.jobId || '') })
      return { preview: false, requiresConfirmation: false, storeId, storeName: current.storeName, before: { dailyBudget: current.dailyBudget }, after: { dailyBudget: target }, delta: target - current.dailyBudget, write, adjustment, verified: write.verified }
    } finally {
      this.promotionLocks.delete(storeId)
    }
  }

  attachPromotionPrediction(store, history) {
    const nowMs = now()
    const prior = (history || [])
      .map(snapshot => ({ at: snapshot.at, row: (snapshot.stores || []).find(item => item.storeId === store.storeId) }))
      .filter(item => item.row && !item.row.error && item.at < (store.readAt || nowMs))
      .sort((a, b) => b.at - a.at)[0]
    let rate = 0
    let rateSource = 'day-average'
    if (prior) {
      const deltaSpend = Number(store.todaySpend) - Number(prior.row.todaySpend)
      const deltaHours = (nowMs - prior.at) / 3600000
      if (deltaSpend >= 0 && deltaHours >= 0.01) {
        rate = deltaSpend / deltaHours
        rateSource = 'snapshot-delta'
      }
    }
    if (!rate) {
      const start = new Date(nowMs)
      start.setHours(9, 0, 0, 0)
      const hours = Math.max(1, (nowMs - start.getTime()) / 3600000)
      rate = Number(store.todaySpend) / hours
    }
    const remaining = Number(store.remainingDaily)
    const hoursLeft = rate > 0 && Number.isFinite(remaining) ? remaining / rate : null
    const predictedAt = hoursLeft !== null ? nowMs + hoursLeft * 3600000 : null
    const endOfDay = new Date(nowMs)
    endOfDay.setHours(23, 59, 59, 999)
    const willExhaustToday = predictedAt !== null && predictedAt <= endOfDay.getTime()
    const label = predictedAt === null ? '数据不足' : new Date(predictedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    return {
      ...store,
      spendRatePerHour: Math.round(rate * 100) / 100,
      spendRateSource: rateSource,
      predictedExhaustAt: predictedAt,
      predictedExhaustLabel: label,
      predictedExhaustDay: predictedAt === null ? '' : new Date(predictedAt).toDateString() === new Date(nowMs).toDateString() ? 'today' : 'later',
      willExhaustToday,
      depletionRisk: hoursLeft === null ? 'unknown' : hoursLeft < 2 ? 'high' : hoursLeft < 4 ? 'medium' : 'low',
    }
  }

  async capturePromotionSnapshots() {
    if (this.promotionReading) return { skipped: true, reason: 'already-running' }
    const storeIds = this.promotionDefaultStoreIds.length ? this.promotionDefaultStoreIds : (this.stores || []).filter(store => this.sessionFor(store.id).state === 'running').map(store => store.id)
    if (!storeIds.length) return { skipped: true, reason: 'no-running-stores' }
    this.promotionReading = true
    try {
      const result = await this.promotionBudgets({ storeIds })
      return { skipped: false, readAt: result.readAt, stores: result.stores.length }
    } finally {
      this.promotionReading = false
    }
  }

  async promotionBudgets(input = {}) {
    const requested = Array.isArray(input.storeIds) ? input.storeIds.filter(Boolean).map(String) : []
    const running = (this.stores || []).filter(store => this.sessionFor(store.id).state === 'running').map(store => store.id)
    const storeIds = requested.length ? requested : (this.promotionDefaultStoreIds.length ? this.promotionDefaultStoreIds : running)
    const results = []
    for (const storeId of storeIds) {
      try { results.push(await this.readPromotionBudget(storeId, { keepPage: false })) } catch (error) { results.push({ storeId, storeName: this.sessionFor(storeId).store?.name || storeId, error: error instanceof Error ? error.message : String(error), readAt: now() }) }
    }
    const history = await this.loadPromotionHistory()
    const predicted = results.map(store => store.error ? store : this.attachPromotionPrediction(store, history))
    const recorded = await this.recordPromotionBudgets(predicted)
    return { readAt: now(), stores: predicted, snapshots: recorded.snapshots }
  }

  async loadPromotionAdjustments() {
    try { const raw = JSON.parse(await fsp.readFile(this.promotionAdjustmentFile, 'utf8')); return Array.isArray(raw?.adjustments) ? raw.adjustments : [] } catch { return [] }
  }

  async recordPromotionAdjustment(input = {}) {
    const adjustments = await this.loadPromotionAdjustments()
    const adjustment = { id: 'pbadj-' + now() + '-' + Math.random().toString(36).slice(2, 6), at: now(), operator: 'agent', ...input }
    adjustments.unshift(adjustment)
    await fsp.writeFile(this.promotionAdjustmentFile, JSON.stringify({ version: 1, adjustments: adjustments.slice(0, 200) }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return adjustment
  }

  async promotionAdjustmentHistory(storeId = '', limit = 50) {
    const adjustments = await this.loadPromotionAdjustments()
    return { adjustments: adjustments.filter(item => !storeId || item.storeId === storeId).slice(0, Math.max(1, Math.min(200, Number(limit) || 50))) }
  }

  async ensureSessionCdp(storeId) {
    const session = this.sessionFor(storeId)
    if (session.cdp && !session.cdp.closed && session.state === 'running') return session
    try { if (session.state === 'running' || session.state === 'booting') await session.stop() } catch {}
    await session.launch()
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 500))
      if (session.cdp && !session.cdp.closed && session.state === 'running') return session
    }
    throw new UserError('门店浏览器未恢复：CDP 目标页不可用')
  }

  async promotionPreflight(storeId) {
    const session = this.sessionFor(storeId)
    const base = { storeId, storeName: session.store?.name || storeId, at: now() }
    if (session.state !== 'running') return { ...base, ok: false, code: 'STORE_STOPPED', message: '门店未运行' }
    if (!session.cdp || session.cdp.closed) return { ...base, ok: false, code: 'CDP_CLOSED', message: 'CDP 连接已关闭，需要重启门店浏览器' }
    try {
      const result = await Promise.race([
        session.cdp.send('Runtime.evaluate', { expression: '({ title: document.title, url: location.href })', returnByValue: true }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('CDP 响应超时')), 8000)),
      ])
      const value = result?.result?.value || {}
      return { ...base, ok: true, code: 'OK', title: value.title || '', url: value.url || '' }
    } catch (error) {
      return { ...base, ok: false, code: 'CDP_TIMEOUT', message: error instanceof Error ? error.message : String(error) }
    }
  }

  async waitForPageText(session, includes, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    let last = ''
    while (Date.now() < deadline) {
      try {
        const result = await Promise.race([
          session.cdp.send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('CDP 响应超时')), 5000)),
        ])
        last = String(result?.result?.value || '')
        if (last.includes(includes)) return { ready: true, text: last }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 600))
    }
    return { ready: false, text: last }
  }

  async loadPromotionJobs() {
    try { const raw = JSON.parse(await fsp.readFile(this.promotionJobsFile, 'utf8')); return Array.isArray(raw?.jobs) ? raw.jobs : [] } catch { return [] }
  }

  async savePromotionJobs(jobs) {
    await fsp.writeFile(this.promotionJobsFile, JSON.stringify({ version: 1, jobs: jobs.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async capturePromotionEvidence(storeId) {
    const session = this.sessionFor(storeId)
    const evidence = { at: now(), storeId, state: session.state, code: '', message: '', title: '', url: '', text: '' }
    try {
      const preflight = await this.promotionPreflight(storeId)
      evidence.code = preflight.code
      evidence.message = preflight.message || ''
      evidence.title = preflight.title || ''
      evidence.url = preflight.url || ''
      if (session.cdp && !session.cdp.closed) {
        const result = await session.cdp.send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText.slice(0, 1200) : ""', returnByValue: true, timeout: 5000 })
        evidence.text = String(result?.result?.value || '')
      }
    } catch (error) {
      evidence.message = error instanceof Error ? error.message : String(error)
    }
    return evidence
  }

  async createPromotionJob(input = {}) {
    if (input.confirm !== true) throw new UserError('创建预算任务必须显式 confirm=true')
    const storeId = String(input.storeId || '').trim()
    if (!storeId) throw new UserError('storeId 必填')
    const operationId = String(input.operationId || '').trim() || `promo-${storeId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const jobs = await this.loadPromotionJobs()
    const existing = jobs.find(job => job.operationId === operationId)
    if (existing) return existing
    const active = jobs.find(job => job.storeId === storeId && ['queued', 'running', 'verifying'].includes(job.status))
    if (active) throw new UserError('该门店已有预算任务进行中：' + active.id)
    const job = { id: 'pjob-' + now() + '-' + Math.random().toString(36).slice(2, 6), operationId, storeId, storeName: this.sessionFor(storeId).store?.name || storeId, mode: input.mode === 'set' ? 'set' : 'add', amount: Number(input.amount), expectedBefore: input.expectedBefore === undefined ? null : Number(input.expectedBefore), alertId: String(input.alertId || ''), status: 'queued', attempts: 0, createdAt: now(), updatedAt: now(), error: '', evidence: null, result: null }
    jobs.unshift(job)
    await this.savePromotionJobs(jobs)
    setImmediate(() => {
      this.runPromotionJob(job.id).catch(error => log('promotion job failed', error))
    })
    return job
  }

  async updatePromotionJob(id, patch = {}) {
    const jobs = await this.loadPromotionJobs()
    const job = jobs.find(item => item.id === id)
    if (!job) throw new UserError('预算任务不存在')
    Object.assign(job, patch, { updatedAt: now() })
    await this.savePromotionJobs(jobs)
    return job
  }

  async runPromotionJob(id) {
    const jobs = await this.loadPromotionJobs()
    const job = jobs.find(item => item.id === id)
    if (!job) throw new UserError('预算任务不存在')
    if (job.status !== 'queued') return job
    await this.updatePromotionJob(id, { status: 'running', startedAt: now(), attempts: (job.attempts || 0) + 1 })
    try {
      const result = await this.adjustPromotionBudget({ storeId: job.storeId, mode: job.mode, amount: job.amount, expectedBefore: job.expectedBefore === null ? undefined : job.expectedBefore, confirm: true, operationId: job.operationId, jobId: job.id })
      await this.updatePromotionJob(id, { status: result.verified ? 'succeeded' : 'failed', finishedAt: now(), result, verified: result.verified === true, error: result.verified ? '' : 'readback-mismatch' })
      if (result.verified && job.alertId) {
        try { await this.acknowledgeAlert(job.alertId) } catch (_) {}
      }
    } catch (error) {
      const evidence = await this.capturePromotionEvidence(job.storeId)
      await this.updatePromotionJob(id, { status: 'failed', finishedAt: now(), error: error instanceof Error ? error.message : String(error), evidence })
    }
    return this.promotionJobs().then(result => result.jobs.find(item => item.id === id))
  }

  async promotionJobs(limit = 20) {
    const jobs = await this.loadPromotionJobs()
    return { jobs: jobs.slice(0, Math.max(1, Math.min(100, Number(limit) || 20))) }
  }

  async retryPromotionJob(id) {
    const jobs = await this.loadPromotionJobs()
    const old = jobs.find(item => item.id === id)
    if (!old) throw new UserError('预算任务不存在')
    if (!['failed', 'cancelled'].includes(old.status)) throw new UserError('只有失败/取消任务可以重试')
    return this.createPromotionJob({ storeId: old.storeId, mode: old.mode, amount: old.amount, expectedBefore: old.expectedBefore === null ? undefined : old.expectedBefore, confirm: true })
  }

  async saveStoreSnapshot(storeId, buffer) {
    if (!storeId || !buffer) return false
    try {
      await fsp.mkdir(this.snapshotDir, { recursive: true })
      await fsp.writeFile(path.join(this.snapshotDir, sanitizeCredentialId(storeId) + '.jpg'), buffer)
      return true
    } catch { return false }
  }

  async loadStoreSnapshot(storeId) {
    try { return await fsp.readFile(path.join(this.snapshotDir, sanitizeCredentialId(storeId) + '.jpg')) } catch { return null }
  }

  async storeSnapshotInfo(storeId) {
    const file = path.join(this.snapshotDir, sanitizeCredentialId(storeId) + '.jpg')
    try {
      const stat = await fsp.stat(file)
      return { storeId, exists: true, bytes: stat.size, modifiedAt: stat.mtimeMs, url: '/merchant-wall/api/stores/' + encodeURIComponent(storeId) + '/snapshot' }
    } catch {
      return { storeId, exists: false, bytes: 0, modifiedAt: 0, url: '/merchant-wall/api/stores/' + encodeURIComponent(storeId) + '/snapshot' }
    }
  }

  async capturePromotionBudgetApi(storeId) {
    const session = await this.ensureSessionCdp(storeId)
    const originalUrl = session.currentUrl || ''
    const captured = []
    let pausedHandler = null
    try {
      await this.openPromotionPlanPage(session)
      pausedHandler = params => {
        const request = params?.request || {}
        const method = String(request.method || 'GET')
        const url = String(request.url || '')
        if (method !== 'GET') {
          const record = { method, url, postData: String(request.postData || '').slice(0, 4000) }
          captured.push(record)
          session.cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Aborted' }).catch(() => {})
        } else {
          session.cdp.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {})
        }
      }
      const off = session.cdp.on('Fetch.requestPaused', pausedHandler)
      await session.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
      const open = await session.cdp.send('Runtime.evaluate', { expression: `(() => {
        const el = document.querySelector('.daily-budget-right-new') || document.querySelector('.daily-budget-arrow');
        if (!el) return { clicked: false };
        let node = el;
        while (node) {
          const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
          if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true }; }
          node = node.parentElement;
        }
        if (typeof el.click === 'function') { el.click(); return { clicked: true }; }
        return { clicked: false };
      })()`, returnByValue: true })
      await new Promise(resolve => setTimeout(resolve, 1500))
      const fill = await session.cdp.send('Runtime.evaluate', { expression: `(() => {
        const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0);
        if (!input) return { filled: false };
        const current = Number(input.value) || 200;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, String(current + 1));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return { filled: true, value: input.value };
      })()`, returnByValue: true })
      await new Promise(resolve => setTimeout(resolve, 500))
      await session.cdp.send('Runtime.evaluate', { expression: `(() => {
        const buttons = Array.from(document.querySelectorAll('div,span,button')).filter(el => String(el.textContent || '').trim() === '立即更新' && el.getBoundingClientRect().width > 0);
        for (const el of buttons) {
          let node = el; let clicked = false;
          while (node) {
            const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
            if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); clicked = true; break; }
            node = node.parentElement;
          }
          if (!clicked && typeof el.click === 'function') el.click();
        }
        return { count: buttons.length };
      })()`, returnByValue: true })
      await new Promise(resolve => setTimeout(resolve, 4000))
      await session.cdp.send('Fetch.disable').catch(() => {})
      off()
      pausedHandler = null
      return { storeId, opened: open?.result?.value || null, filled: fill?.result?.value || null, captured, note: captured.length ? '已捕获并 abort，未写入' : '没有捕获到 POST 请求' }
    } finally {
      try { if (pausedHandler) { await session.cdp.send('Fetch.disable'); } } catch {}
      if (originalUrl && originalUrl !== session.currentUrl) { try { await session.navigate(originalUrl) } catch {} }
    }
  }

  bucketKeyFor(ms, bucket = 'hour') {
    const d = new Date(ms)
    const p = n => String(n).padStart(2, '0')
    return bucket === 'day' ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`
  }

  async modelRoiContext(modelId, input = {}) {
    const report = this.modelTelemetry.roiReport({ modelId, from: input.from, to: input.to, bucket: input.bucket || 'hour', storeId: input.storeId })
    const storeId = String(input.storeId || '').trim()
    if (!storeId) return { ...report, alignment: { available: false, reason: '模型用量未归属门店', promotionSpend: 0, discountRows: 0, totalSpend: 0, contribution: 0, revenueAvailable: false } }
    const bucket = input.bucket === 'day' ? 'day' : 'hour'
    const promo = new Map()
    for (const snapshot of await this.loadPromotionHistory()) {
      const row = (snapshot.stores || []).find(item => item.storeId === storeId)
      if (!row || row.error) continue
      const key = this.bucketKeyFor(snapshot.at, bucket)
      const previous = promo.get(key)
      if (!previous || row.todaySpend > previous.todaySpend) promo.set(key, { at: snapshot.at, todaySpend: Number(row.todaySpend) || 0, dailyBudget: Number(row.dailyBudget) || 0 })
    }
    const discounts = new Map()
    for (const snapshot of (await this.loadDiscountHistory()).snapshots || []) {
      const key = this.bucketKeyFor(snapshot.at, bucket)
      const rows = (snapshot.rows || []).filter(row => row.storeId === storeId)
      discounts.set(key, Math.max(discounts.get(key) || 0, rows.length))
    }
    let promotionSpend = 0
    let discountRows = 0
    const series = (report.series || []).map(item => {
      const promoRow = promo.get(item.bucket)
      const promoValue = promoRow ? promoRow.todaySpend : 0
      const discountValue = discounts.get(item.bucket) || 0
      promotionSpend = Math.max(promotionSpend, promoValue)
      discountRows = Math.max(discountRows, discountValue)
      const totalSpend = Math.round((item.spend + promoValue) * 1000000) / 1000000
      return { ...item, promotionSpend: promoValue, discountRows: discountValue, totalSpend, alignedContribution: Math.round((item.revenue - totalSpend) * 1000000) / 1000000, alignedRoi: totalSpend > 0 ? Math.round(((item.revenue - totalSpend) / totalSpend) * 1000000) / 1000000 : null }
    })
    const revenue = report.totals?.revenue || 0
    const modelSpend = report.totals?.spend || 0
    const totalSpend = Math.round((modelSpend + promotionSpend) * 1000000) / 1000000
    return { ...report, series, alignment: { available: true, promotionSpend, discountRows, totalSpend, contribution: Math.round((revenue - totalSpend) * 1000000) / 1000000, revenueAvailable: revenue > 0, note: '推广花费取小时快照的今日累计最大值；折扣数为该小时快照行数；折扣收入未接入' } }
  }

  async loadProductSnapshot(storeId) {
    try {
      return JSON.parse(await fsp.readFile(path.join(this.productDir, `${sanitizeCredentialId(storeId)}.json`), 'utf8'))
    } catch {
      return null
    }
  }

  flattenProductSnapshot(payload) {
    const rows = []
    if (!payload || !Array.isArray(payload.products)) return rows
    for (const product of payload.products) {
      const skus = Array.isArray(product.skus) && product.skus.length > 0 ? product.skus : [{ id: product.skuId || 0, price: product.price, stock: product.stock, sellStatus: product.sellStatus }]
      for (const sku of skus) {
        rows.push({
          storeId: payload.storeId,
          storeName: payload.storeName || payload.storeId,
          platform: payload.platform || '',
          spuId: Number(product.id) || 0,
          skuId: Number(sku.id) || Number(product.skuId) || 0,
          name: product.name || '',
          spec: sku.spec || '',
          skuCode: sku.upcCode || product.upcCode || product.spuCode || '',
          price: Number(sku.price || product.price) || 0,
          stock: Number(sku.stock || product.stock) || 0,
          sellStatus: Number(sku.sellStatus ?? product.sellStatus) || 0,
          category: product.category || '',
          snapshotAt: Number(payload.at) || 0,
        })
      }
    }
    return rows
  }

  async productBatchSnapshot(input = {}) {
    const ids = Array.isArray(input.storeIds) ? input.storeIds.map(item => String(item)).filter(Boolean) : []
    if (ids.length === 0) throw new UserError('至少选择一家门店')
    const stores = []
    const rows = []
    for (const id of ids) {
      const store = this.findStore(id)
      const session = this.sessionFor(id)
      if (session.state !== 'running') throw new UserError('门店未运行，无法抓取商品快照：' + store.name)
      if (store.platform !== 'meituan') throw new UserError('Phase 0 暂时只支持美团商品快照')
      const login = await session.inspectLogin(session.activeTarget)
      if (login.status === 'login_required') throw new UserError('门店需要登录：' + store.name)
      await session.navigate('https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list')
      await new Promise(resolve => setTimeout(resolve, 1800))
      const result = await this.syncStoreProducts(id)
      const payload = await this.loadProductSnapshot(id)
      const storeRows = this.flattenProductSnapshot(payload)
      rows.push(...storeRows)
      stores.push({ id, name: store.name, total: result.total, count: storeRows.length, at: payload?.at || 0 })
    }
    return { ok: true, action: 'snapshot', at: now(), stores, rows, totals: { stores: stores.length, skus: rows.length } }
  }

  async productBatchPreview(input = {}) {
    const ids = Array.isArray(input.storeIds) ? input.storeIds.map(item => String(item)).filter(Boolean) : []
    if (ids.length === 0) throw new UserError('至少选择一家门店')
    const action = ['price', 'stock', 'shelf'].includes(input.action) ? input.action : ''
    if (!action) throw new UserError('action 必须是 price / stock / shelf')
    const value = Number(input.value)
    if (!Number.isFinite(value)) throw new UserError('value 必须是数字')
    if (action === 'price' && value <= 0) throw new UserError('价格必须大于 0')
    if (action === 'stock' && (value < 0 || value > 99999)) throw new UserError('库存必须在 0–99999')
    if (action === 'shelf' && value !== 0 && value !== 1) throw new UserError('上下架值必须是 0 或 1')
    const minPrice = Number(input.minPrice)
    const maxPrice = Number(input.maxPrice)
    const maxChangePercent = Number(input.maxChangePercent)
    const filter = String(input.filter || '').trim().toLowerCase()
    const rows = []
    const blockers = []
    let changed = 0
    for (const id of ids) {
      const store = this.findStore(id)
      const payload = await this.loadProductSnapshot(id)
      if (!payload) {
        blockers.push({ storeId: id, storeName: store.name, code: 'SNAPSHOT_MISSING', message: '该门店还没有商品快照，请先执行 Phase 0' })
        continue
      }
      for (const row of this.flattenProductSnapshot(payload)) {
        if (filter && ![row.name, row.skuCode, row.spec, String(row.skuId)].some(text => String(text || '').toLowerCase().includes(filter))) continue
        if (rows.length >= 500) break
        const before = action === 'price' ? row.price : action === 'stock' ? row.stock : row.sellStatus
        const after = value
        const rowBlockers = []
        if (action === 'price') {
          if (Number.isFinite(minPrice) && value < minPrice) rowBlockers.push({ code: 'PRICE_TOO_LOW', message: '低于最低价 ' + minPrice })
          if (Number.isFinite(maxPrice) && value > maxPrice) rowBlockers.push({ code: 'PRICE_TOO_HIGH', message: '高于最高价 ' + maxPrice })
          if (before > 0 && Number.isFinite(maxChangePercent) && Math.abs(value - before) / before * 100 > maxChangePercent) rowBlockers.push({ code: 'PRICE_CHANGE_TOO_LARGE', message: '涨跌幅超过 ' + maxChangePercent + '%' })
        }
        if (action === 'shelf' && value === 0 && row.sellStatus === 0) rowBlockers.push({ code: 'ALREADY_OFF_SALE', message: '当前已下架' })
        const isChanged = before !== after
        if (isChanged) changed += 1
        rows.push({ ...row, action, before, after, changed: isChanged, blockers: rowBlockers })
      }
    }
    const blocked = rows.filter(row => row.blockers.length > 0).length
    return { ok: blocked === 0, dryRun: true, action, value, at: now(), rows, totals: { stores: ids.length, skus: rows.length, changed, blocked }, blockers: blockers.concat(rows.flatMap(row => row.blockers.map(item => ({ storeId: row.storeId, skuId: row.skuId, ...item })))) }
  }


  async loadProductAliases() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productAliasFile, 'utf8'))
      const aliases = raw && typeof raw.aliases === 'object' && raw.aliases ? raw.aliases : {}
      const out = {}
      for (const [from, to] of Object.entries(aliases)) {
        if (typeof from === 'string' && from && typeof to === 'string' && to && from !== to) out[from] = to
      }
      return out
    } catch {
      return {}
    }
  }

  async saveProductAliases(aliases) {
    await fsp.mkdir(this.dataDir, { recursive: true })
    const payload = { version: 1, updatedAt: now(), aliases }
    await fsp.writeFile(this.productAliasFile, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  resolveProductAlias(key, aliases) {
    let current = key
    const seen = new Set()
    for (let i = 0; i < 20; i += 1) {
      if (seen.has(current)) break
      seen.add(current)
      const next = aliases[current]
      if (typeof next !== 'string' || !next || next === current) break
      current = next
    }
    return current
  }

  mergeProductGroups(target, source) {
    target.productCount += source.productCount
    for (const id of source.storeIds) target.storeIds.add(id)
    target.prices.push(...source.prices)
    target.totalStock += source.totalStock
    target.strongCount += source.strongCount
    target.weakCount += source.weakCount
    for (const category of source.categories) target.categories.add(category)
    target.products.push(...source.products)
    target.aliasKeys.push(source.key, ...(source.aliasKeys || []))
  }

  async setProductAlias(fromKey, toKey) {
    const from = String(fromKey || '').trim()
    const to = String(toKey || '').trim()
    if (!from || !to || from === to) throw new UserError('归并需要两个不同的商品组')
    const aliases = await this.loadProductAliases()
    const resolvedTo = this.resolveProductAlias(to, aliases)
    if (resolvedTo === from) throw new UserError('不能循环归并')
    aliases[from] = resolvedTo
    await this.saveProductAliases(aliases)
    return { aliases }
  }

  async removeProductAlias(key) {
    const target = String(key || '').trim()
    const aliases = await this.loadProductAliases()
    if (aliases[target]) delete aliases[target]
    await this.saveProductAliases(aliases)
    return { aliases }
  }

  async similarProductGroups(key, limit = 8, options = {}) {
    const aggregate = await this.aggregateProducts(options)
    const source = aggregate.groups.find(group => group.key === key)
    if (!source) return { group: null, candidates: [] }
    const scored = []
    for (const group of aggregate.groups) {
      if (group.key === key) continue
      const score = productSimilarityScore(source.name, group.name)
      if (score < 0.2) continue
      scored.push({
        key: group.key,
        name: group.name,
        score: Math.round(score * 1000) / 1000,
        productCount: group.productCount,
        storeCount: group.storeCount,
        minPrice: group.minPrice,
        maxPrice: group.maxPrice,
      })
    }
    scored.sort((a, b) => b.score - a.score || b.productCount - a.productCount)
    return { group: { key: source.key, name: source.name }, candidates: scored.slice(0, Math.max(1, Math.min(20, limit))) }
  }

  productScopeStores(options = {}) {
    const scope = options.scope === 'platform' || options.scope === 'physical' || options.scope === 'unbound' ? options.scope : 'all'
    const platform = typeof options.platform === 'string' ? options.platform : ''
    const physicalStoreId = typeof options.physicalStoreId === 'string' ? options.physicalStoreId : ''
    return this.stores.filter(store => {
      if (scope === 'platform') return platform !== '' && store.platform === platform
      if (scope === 'physical') return physicalStoreId !== '' && store.physicalStoreId === physicalStoreId
      if (scope === 'unbound') return !store.physicalStoreId
      return true
    })
  }

  async productMergeSuggestions(threshold = 0.55, limit = 30, options = {}) {
    const minScore = Math.max(0.2, Math.min(1, Number(threshold) || 0.55))
    const maxItems = Math.max(1, Math.min(100, Number(limit) || 30))
    const aggregate = await this.aggregateProducts(options)
    const groups = aggregate.groups.slice(0, 500)
    const out = []
    for (let i = 0; i < groups.length; i += 1) {
      for (let j = i + 1; j < groups.length; j += 1) {
        const left = groups[i]
        const right = groups[j]
        const score = productSimilarityScore(left.name, right.name)
        if (score < minScore) continue
        const leftWeight = left.storeCount * 1000 + left.productCount
        const rightWeight = right.storeCount * 1000 + right.productCount
        const from = leftWeight >= rightWeight ? right : left
        const to = leftWeight >= rightWeight ? left : right
        out.push({
          fromKey: from.key,
          toKey: to.key,
          fromName: from.name,
          toName: to.name,
          score: Math.round(score * 1000) / 1000,
          fromProducts: from.productCount,
          toProducts: to.productCount,
          fromStores: from.storeCount,
          toStores: to.storeCount,
        })
      }
    }
    out.sort((a, b) => b.score - a.score || b.toStores - a.toStores)
    return { threshold: minScore, count: out.length, suggestions: out.slice(0, maxItems) }
  }

  productScopeOptions(source = {}) {
    const get = key => (source && typeof source.get === 'function' ? source.get(key) : source[key])
    const scope = get('scope')
    return {
      scope: scope === 'platform' || scope === 'physical' || scope === 'unbound' ? scope : 'all',
      platform: String(get('platform') || ''),
      physicalStoreId: String(get('physicalStoreId') || ''),
    }
  }

  async syncStoreTraffic(storeId) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const store = session.store
    let originalUrl = ''
    try {
      const current = await session.cdp.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true })
      originalUrl = current && current.result ? String(current.result.value || '') : ''
    } catch {}
    try {
      await session.cdp.send('Page.enable')
      await session.cdp.send('Page.navigate', { url: 'https://shangoue.meituan.com/seller/business-traffic-analysis/BusinessTrafficAnalysisPC' })
      let text = ''
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 1500))
        const result = await session.cdp.send('Runtime.evaluate', {
          expression: `(() => {
            const out = [];
            const walk = (doc, depth) => {
              try {
                const body = doc && doc.body ? String(doc.body.innerText || '').trim() : '';
                if (body) out.push(body);
                if (depth > 2) return;
                for (const frame of doc.querySelectorAll('iframe')) {
                  try { if (frame.contentDocument) walk(frame.contentDocument, depth + 1); } catch {}
                }
              } catch {}
            };
            walk(document, 0);
            return out.join('\\n---FRAME---\\n');
          })()`,
          returnByValue: true,
          timeout: 20000,
        })
        text = result && result.result ? String(result.result.value || '') : ''
        if (text.includes('曝光人数') && text.length > 300) break
      }
      if (!text || !text.includes('曝光人数')) throw new UserError('流量分析页未就绪')
      const parseNumber = label => {
        const match = text.match(new RegExp(label + '\\s*\\n?\\s*([\\d,]+)\\s*\\n?\\s*人'))
        return match ? Number(match[1].replace(/,/g, '')) : 0
      }
      const parsePercent = label => {
        const match = text.match(new RegExp(label + '\\s*\\n?\\s*([\\d.]+)\\s*\\n?\\s*%'))
        return match ? Number(match[1]) : 0
      }
      const overall = text.match(/曝光人数为([\d,]+)人，较上周期同时段([\d.+-]+)%/)
      const overallRate = text.match(/曝光-下单率为([\d.]+)%，较上周期同时段([\d.+-]+)%/)
      const topChannel = text.match(/曝光人数贡献最大的是([^，,]+?)渠道，占比([\d.]+)%/)
      const statDate = text.match(/统计周期：(\d{4}-\d{2}-\d{2})/)
      const payload = {
        storeId: store.id,
        storeName: store.name,
        at: now(),
        statDate: statDate ? statDate[1] : '',
        exposurePeople: parseNumber('曝光人数'),
        orderPeople: parseNumber('下单人数'),
        entryRate: parsePercent('曝光-入店率'),
        orderRate: parsePercent('曝光-下单率'),
        entryOrderRate: parsePercent('入店-下单率'),
        exposureTrend: overall ? Number(overall[2]) : 0,
        orderRateTrend: overallRate ? Number(overallRate[2]) : 0,
        topChannel: topChannel ? { name: topChannel[1], share: Number(topChannel[2]) } : null,
        raw: text.slice(0, 12000),
      }
      await fsp.mkdir(this.trafficDir, { recursive: true })
      await fsp.writeFile(path.join(this.trafficDir, `${sanitizeCredentialId(store.id)}.json`), JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
      const historyDir = path.join(this.trafficHistoryDir, sanitizeCredentialId(store.id))
      await fsp.mkdir(historyDir, { recursive: true })
      await fsp.writeFile(path.join(historyDir, `${payload.at}.json`), JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
      const names = (await fsp.readdir(historyDir)).filter(name => name.endsWith('.json')).sort()
      for (const name of names.slice(0, Math.max(0, names.length - 60))) {
        await fsp.rm(path.join(historyDir, name), { force: true })
      }
      return payload
    } finally {
      if (originalUrl && /^https?:\/\//.test(originalUrl)) {
        try { await session.cdp.send('Page.navigate', { url: originalUrl }) } catch {}
      }
    }
  }

  async loadStoreTraffic(storeId) {
    try {
      return JSON.parse(await fsp.readFile(path.join(this.trafficDir, `${sanitizeCredentialId(storeId)}.json`), 'utf8'))
    } catch {
      return null
    }
  }

  async readTrafficHistory(storeId, limit = 30) {
    const dir = path.join(this.trafficHistoryDir, sanitizeCredentialId(storeId))
    try {
      const names = (await fsp.readdir(dir)).filter(name => name.endsWith('.json')).sort().reverse().slice(0, Math.max(1, Math.min(60, limit)))
      const out = []
      for (const name of names) {
        try { out.push(JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'))) } catch {}
      }
      return out
    } catch {
      return []
    }
  }

  async loadTrafficSchedule() {
    try {
      return normalizeTrafficSchedule(JSON.parse(await fsp.readFile(this.trafficScheduleFile, 'utf8')))
    } catch {
      return normalizeTrafficSchedule({})
    }
  }

  async saveTrafficSchedule(patch = {}) {
    const current = await this.loadTrafficSchedule()
    const next = normalizeTrafficSchedule({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) })
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.trafficScheduleFile, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    return next
  }

  async runScheduledTraffic(force = false) {
    if (this.trafficScheduleRunning) return { skipped: true }
    this.trafficScheduleRunning = true
    try {
      const result = await this.syncAllTraffic()
      const results = Array.isArray(result.results) ? result.results : []
      const failed = results.filter(item => item && item.error)
      const status = failed.length === 0 ? 'ok' : failed.length === results.length ? 'error' : 'partial'
      const nowDate = new Date()
      const dateKey = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`
      const schedule = await this.saveTrafficSchedule({
        lastRunDate: dateKey,
        lastRunAt: now(),
        lastStatus: status,
        lastError: failed.map(item => `${item.storeId || ''} ${item.error || ''}`.trim()).join('; ').slice(0, 500),
      })
      return { results, schedule, forced: force }
    } catch (error) {
      await this.saveTrafficSchedule({ lastStatus: 'error', lastError: error instanceof Error ? error.message : String(error), lastRunAt: now() })
      throw error
    } finally {
      this.trafficScheduleRunning = false
    }
  }

  async checkTrafficSchedule() {
    const schedule = await this.loadTrafficSchedule()
    if (!schedule.enabled || this.trafficScheduleRunning || this.scheduleRunning) return
    const nowDate = new Date()
    const dateKey = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`
    if (schedule.lastRunDate === dateKey) return
    const currentTime = `${String(nowDate.getHours()).padStart(2, '0')}:${String(nowDate.getMinutes()).padStart(2, '0')}`
    if (currentTime < schedule.time) return
    await this.runScheduledTraffic(false)
  }

  async syncAllTraffic() {
    const results = []
    for (const store of this.stores) {
      if (store.platform !== 'meituan') continue
      try {
        results.push(await this.syncStoreTraffic(store.id))
      } catch (error) {
        results.push({ storeId: store.id, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { results }
  }

  async storeAnalytics() {
    const rows = []
    for (const store of this.stores) {
      const latest = this.listLatestCollections()[store.id] || null
      const traffic = await this.loadStoreTraffic(store.id)
      const fields = {}
      for (const page of latest?.pages || []) {
        for (const field of page.fields || []) {
          if (!(field.key in fields)) fields[field.key] = field.value
        }
      }
      let productTotal = 0
      let stockout = 0
      let offShelf = 0
      try {
        const payload = JSON.parse(await fsp.readFile(path.join(this.productDir, `${sanitizeCredentialId(store.id)}.json`), 'utf8'))
        for (const product of payload.products || []) {
          productTotal += 1
          if (Number(product.stock) === 0) stockout += 1
          if (Number(product.sellStatus) === 1) offShelf += 1
        }
      } catch {}
      const reviewScore = Number(String(fields.reviewBizScore || '0').replace(/[^\d.]/g, '')) || 0
      const unread = Number(fields.violationUnread || 0) || 0
      const revenue = Number(String(fields.settleIncome || fields.revenueToday || '0').replace(/[^\d.-]/g, '')) || 0
      const orders = Number(fields.validOrders || fields.orderCount || 0) || 0
      const exposure = traffic ? traffic.exposurePeople : 0
      const orderRate = traffic ? traffic.orderRate : 0
      const stockoutRatio = productTotal > 0 ? stockout / productTotal : 0
      const reviewPart = Math.min(100, (reviewScore / 5) * 100) * 0.35
      const exposurePart = exposure > 0 ? Math.min(100, (Math.log10(exposure + 1) / 3.5) * 100) * 0.2 : 0
      const conversionPart = Math.min(100, orderRate * 12) * 0.25
      const stockPart = (1 - Math.min(1, stockoutRatio * 4)) * 100 * 0.1
      const violationPenalty = Math.min(20, unread * 2)
      const score = Math.max(0, Math.min(100, reviewPart + exposurePart + conversionPart + stockPart + 10 - violationPenalty))
      const grade = score >= 80 ? 'A' : score >= 65 ? 'B' : score >= 50 ? 'C' : 'D'
      const scoreBreakdown = {
        review: { value: reviewScore, points: reviewPart, max: 35 },
        exposure: { value: exposure, points: exposurePart, max: 20 },
        conversion: { value: orderRate, points: conversionPart, max: 25 },
        stock: { value: stockout, points: stockPart, max: 10 },
        base: { points: 10, max: 10 },
        violation: { value: unread, points: -violationPenalty, max: 0 },
      }
      const deductions = [
        { key: 'review', points: Math.max(0, 35 - reviewPart) },
        { key: 'exposure', points: Math.max(0, 20 - exposurePart) },
        { key: 'conversion', points: Math.max(0, 25 - conversionPart) },
        { key: 'stock', points: Math.max(0, 10 - stockPart) },
        { key: 'violation', points: violationPenalty },
      ].filter(item => item.points > 0.05)
      rows.push({
        storeId: store.id,
        name: store.name,
        platform: store.platform,
        state: store.state,
        revenue,
        orders,
        reviewScore,
        unread,
        productTotal,
        stockout,
        offShelf,
        score: Math.round(score * 10) / 10,
        grade,
        scoreBreakdown,
        deductions,
        traffic: traffic ? {
          at: traffic.at,
          statDate: traffic.statDate,
          exposurePeople: traffic.exposurePeople,
          orderPeople: traffic.orderPeople,
          entryRate: traffic.entryRate,
          orderRate: traffic.orderRate,
          entryOrderRate: traffic.entryOrderRate,
          exposureTrend: traffic.exposureTrend,
          orderRateTrend: traffic.orderRateTrend,
          topChannel: traffic.topChannel,
        } : null,
      })
    }
    return { rows, updatedAt: now() }
  }

  async productWorkbench(query = {}) {
    const storeId = String(query.storeId || '')
    const keyword = String(query.keyword || '').trim().toLowerCase()
    const category = String(query.category || '')
    const status = query.status === 'on' || query.status === 'off' ? query.status : ''
    const stockStatus = query.stockStatus === 'out' || query.stockStatus === 'low' ? query.stockStatus : ''
    const minPrice = Number(query.minPrice)
    const maxPrice = Number(query.maxPrice)
    const offset = Math.max(0, Number(query.offset) || 0)
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 50))
    const rows = []
    for (const store of this.stores) {
      if (storeId && store.id !== storeId) continue
      if (store.platform !== 'meituan') continue
      let payload = null
      try {
        payload = JSON.parse(await fsp.readFile(path.join(this.productDir, `${sanitizeCredentialId(store.id)}.json`), 'utf8'))
      } catch {
        continue
      }
      for (const product of payload.products || []) {
        if (keyword && !`${product.name || ''} ${product.spuCode || ''} ${product.skuId || ''}`.toLowerCase().includes(keyword)) continue
        if (category && product.category !== category) continue
        if (status === 'on' && Number(product.sellStatus) !== 0) continue
        if (status === 'off' && Number(product.sellStatus) === 0) continue
        if (stockStatus === 'out' && Number(product.stock) !== 0) continue
        if (stockStatus === 'low' && (Number(product.stock) <= 0 || Number(product.stock) >= 20)) continue
        if (Number.isFinite(minPrice) && minPrice > 0 && Number(product.price) < minPrice) continue
        if (Number.isFinite(maxPrice) && maxPrice > 0 && Number(product.price) > maxPrice) continue
        rows.push({
          storeId: store.id,
          storeName: store.name,
          platform: store.platform,
          spuId: product.id || 0,
          name: product.name || '',
          picture: product.picture || '',
          price: Number(product.price) || 0,
          stock: Number(product.stock) || 0,
          sellStatus: Number(product.sellStatus) || 0,
          category: product.category || '',
          skuId: Number(product.skuId) || 0,
          skuCount: Array.isArray(product.skus) ? product.skus.length : 0,
          skuCodes: Array.isArray(product.skus) ? product.skus.map(sku => sku.upcCode || sku.sourceFoodCode || '').filter(Boolean).slice(0, 2) : [],
        })
      }
    }
    rows.sort((a, b) => a.storeName.localeCompare(b.storeName) || a.name.localeCompare(b.name))
    return { total: rows.length, offset, limit, hasMore: offset + limit < rows.length, rows: rows.slice(offset, offset + limit) }
  }

  async postStoreProductForm(storeId, pathName, fields) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const fieldJson = JSON.stringify(fields)
    const pathJson = JSON.stringify(pathName)
    const expression = `(async () => {
      const fields = ${fieldJson};
      const body = new URLSearchParams();
      for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
      const response = await fetch(${pathJson} + '?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json, text/plain, */*' },
        body: body.toString(),
      });
      let json = null;
      try { json = await response.json(); } catch {}
      return { status: response.status, json };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 30000 })
    const value = result && result.result ? result.result.value : null
    if (!value) throw new UserError('商品接口未返回结果')
    return value
  }

  async readStoreProductTags(storeId) {
    await this.ensureProductPage(storeId)
    const response = await this.postStoreProductForm(storeId, '/reuse/sc/product/retail/r/tagList', {
      wmPoiId: this.findStore(storeId).platformStoreId || '',
      needSmartSort: true,
    })
    const list = response.json?.data?.tagList
    const out = []
    const walk = (items, parentId = 0, level = 1, parentPath = '') => {
      for (const item of Array.isArray(items) ? items : []) {
        if (!item || item.id == null) continue
        const name = String(item.name || '')
        const nodePath = String(item.nodePath || (parentPath ? parentPath + ',' + name : name))
        out.push({
          id: Number(item.id),
          name,
          parentId: Number(item.parentId || item.parent_id || parentId) || 0,
          level: Number(item.level || level) || level,
          nodePath,
          productCount: Number(item.productCount || 0) || 0,
          isLeaf: Number(item.isLeaf || 0) || 0,
        })
        if (Array.isArray(item.subTags)) walk(item.subTags, Number(item.id), level + 1, nodePath)
      }
    }
    walk(list)
    if (out.length > 0) this.productStore.replaceTags(storeId, out)
    return out
  }

  async productSyncAll(input = {}) {
    const requested = Array.isArray(input.storeIds) ? input.storeIds.map(String).filter(Boolean) : []
    const stores = requested.length > 0 ? requested : this.listStores().map(store => store.id)
    const startStores = input.startStores === true
    const stopAfter = input.stopAfter === true
    const supportedPlatforms = new Set(['meituan'])
    const results = []
    for (const storeId of stores) {
      let startedHere = false
      try {
        const store = this.findStore(storeId)
        if (this.sessionFor(storeId).state !== 'running') {
          if (!startStores) { results.push({ storeId, storeName: store.name, platform: store.platform, ok: false, skipped: true, reason: '门店未运行' }); continue }
          await this.startStore(storeId)
          startedHere = true
          await new Promise(resolve => setTimeout(resolve, 1200))
        }
        const session = this.sessionFor(storeId)
        const login = await session.inspectLogin(session.activeTarget)
        if (login.status !== 'logged_in') {
          results.push({ storeId, storeName: store.name, platform: store.platform, ok: false, skipped: true, loginStatus: login.status, reason: '登录态不可用：' + login.status })
          continue
        }
        if (!supportedPlatforms.has(store.platform)) {
          results.push({ storeId, storeName: store.name, platform: store.platform, ok: false, skipped: true, loginStatus: login.status, reason: '平台暂不支持商品快照：' + store.platform })
          continue
        }
        const snapshot = await this.productBatchSnapshot({ storeIds: [storeId] })
        const tags = await this.readStoreProductTags(storeId)
        const links = await this.syncStoreTagLinks(storeId)
        results.push({ storeId, storeName: store.name, platform: store.platform, ok: true, loginStatus: login.status, snapshotSkus: snapshot.totals?.skus || 0, tags: tags.length, links: links.links, startedHere })
      } catch (error) {
        results.push({ storeId, ok: false, error: error instanceof Error ? error.message : String(error), startedHere })
      } finally {
        if (startedHere && stopAfter) {
          try { await this.stopStore(storeId) } catch {}
        }
      }
    }
    return { ok: results.every(item => item.ok || item.skipped), results, totals: { stores: results.length, synced: results.filter(item => item.ok).length, skipped: results.filter(item => item.skipped).length, failed: results.filter(item => !item.ok && !item.skipped).length } }
  }

  async productDataStatusAll() {
    const stores = this.listStores()
    return { stores: stores.map(store => ({ id: store.id, name: store.name, platform: store.platform, state: this.sessionFor(store.id).state, ...this.productStore.dataStatus(store.id) })) }
  }

  baseReconciliation() {
    const stores = this.listStores().filter(store => store.platform === 'meituan')
    const pluginProducts = stores.reduce((sum, store) => sum + this.productStore.dataStatus(store.id).productCount, 0)
    const pluginRoots = stores.reduce((sum, store) => sum + this.productStore.listTags(store.id).filter(tag => Number(tag.parentId) === 0).length, 0)
    const base = this.baseSnapshot || {}
    const parseDate = value => {
      const text = String(value || '')
      if (/^\d{8}$/.test(text)) return Date.parse(text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6, 8) + 'T00:00:00+08:00')
      return 0
    }
    const staleDays = value => {
      const at = parseDate(value)
      return at ? Math.max(0, Math.floor((Date.now() - at) / 86400000)) : null
    }
    return {
      base: { source: base.source, fetchedAt: base.fetchedAt, products: base.products, structureRows: base.structureRows, latestProductDaily: base.latestProductDaily, latestOrderDaily: base.latestOrderDaily },
      plugin: { products: pluginProducts, roots: pluginRoots },
      checks: [
        { id: 'product-count', base: base.products, plugin: pluginProducts, difference: Number(base.products || 0) - pluginProducts, status: Number(base.products || 0) === pluginProducts ? 'consistent' : 'stale' },
        { id: 'root-count', base: base.structureRows, plugin: pluginRoots, difference: Number(base.structureRows || 0) - pluginRoots, status: Number(base.structureRows || 0) === pluginRoots ? 'consistent' : 'stale' },
        { id: 'product-daily', value: base.latestProductDaily, staleDays: staleDays(base.latestProductDaily), status: staleDays(base.latestProductDaily) > 7 ? 'stale' : 'fresh' },
        { id: 'order-daily', value: base.latestOrderDaily, staleDays: staleDays(base.latestOrderDaily), status: staleDays(base.latestOrderDaily) > 7 ? 'stale' : 'fresh' },
      ],
    }
  }

  categoryReconciliation() {
    const pluginStores = this.listStores().filter(store => store.platform === 'meituan')
    const baseRows = Array.isArray(this.baseCategory.categories) ? this.baseCategory.categories : []
    const baseByStore = new Map()
    for (const row of baseRows) {
      if (!baseByStore.has(row.storeId)) baseByStore.set(row.storeId, [])
      baseByStore.get(row.storeId).push(row)
    }
    const stores = []
    for (const [baseStoreId, rows] of baseByStore) {
      const store = pluginStores.find(candidate => String(candidate.platformStoreId || '') === String(baseStoreId))
      const tags = store ? this.productStore.listTags(store.id) : []
      const roots = tags.filter(tag => Number(tag.parentId) === 0)
      const baseIds = new Set(rows.map(row => String(row.categoryId)))
      const pluginIds = new Set(roots.map(tag => String(tag.id)))
      const tagNameById = new Map(tags.map(tag => [String(tag.id), tag.name]))
      const baseNameById = new Map(rows.map(row => [String(row.categoryId), row.name]))
      stores.push({
        baseStoreId,
        baseStoreName: rows[0]?.storeName || '',
        pluginStoreId: store?.id || '',
        pluginStoreName: store?.name || '',
        baseRoots: rows.length,
        pluginRoots: roots.length,
        difference: rows.length - roots.length,
        baseOnlyIds: [...baseIds].filter(id => !pluginIds.has(id)),
        pluginOnlyIds: [...pluginIds].filter(id => !baseIds.has(id)),
        baseOnlyNames: [...baseIds].filter(id => !pluginIds.has(id)).map(id => baseNameById.get(id) || id),
        pluginOnlyNames: [...pluginIds].filter(id => !baseIds.has(id)).map(id => tagNameById.get(id) || id),
      })
    }
    return { baseRows: baseRows.length, stores }
  }

  async productDataStatus(storeId) {
    return this.productStore.dataStatus(String(storeId || ''))
  }

  async financeExport(input = {}) {
    const storeId = String(input.storeId || '').trim()
    if (!storeId) throw new UserError('storeId 必填')
    const store = this.findStore(storeId)
    if (!store) throw new UserError('门店不存在：' + storeId)
    if (store.platform !== 'meituan') throw new UserError('当前财务导出只支持美团门店')
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') await this.startStore(storeId)
    if (!String(session.currentUrl || '').includes('shangoue.meituan.com')) {
      await session.navigate('https://shangoue.meituan.com/#/page/finance/pc#/reconciliation')
      await new Promise((resolve) => setTimeout(resolve, 2500))
    }
    const now = new Date()
    const localDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(input.to || '')) ? String(input.to) : localDate(now)
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(input.from || '')) ? String(input.from) : to.slice(0, 4) + '-01-01'
    if (from > to) throw new UserError('from 不能晚于 to')
    const wmPoiId = String(store.platformStoreId || '')
    if (!wmPoiId) throw new UserError('门店缺少平台门店 ID')
    const expression = `(async () => {
      const wmPoiId = ${JSON.stringify(wmPoiId)};
      const from = ${JSON.stringify(from)};
      const to = ${JSON.stringify(to)};
      const api = '/finance/pc/api/mall';
      const errors = [];
      const get = async (path, params = {}) => {
        const query = new URLSearchParams(Object.assign({ wmPoiId, businessLine: '9', yodaReady: 'h5', csecplatform: '4', csecversion: '4.3.0' }, params)).toString();
        let last = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const res = await fetch(api + path + '?' + query, { credentials: 'include' });
          let json = null;
          try {
            json = await res.json();
          } catch (error) {
            last = { path, status: res.status, error: String(error), expected: (path === '/v1/invoice' && res.status === 404) || path === '/v1/account/simpleInfo' };
            if (attempt < 2) { await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1))); continue; }
            errors.push(last);
            return null;
          }
          if (json && json.code === 0) return json;
          last = { path, status: res.status, code: json?.code, message: json?.msg || 'non-zero', expected: (path.endsWith('/getBillDownloadList') && json?.code === 2006) || (path === '/v1/invoice' && res.status === 404) || path === '/v1/account/simpleInfo' };
          if (json?.code === 1 && /频次|过高|稍后/.test(String(json?.msg || '')) && attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
            continue;
          }
          errors.push(last);
          return json;
        }
        if (last) errors.push(last);
        return null;
      };
      const chunk = (start, end) => {
        const out = [];
        let cursor = new Date(start + 'T00:00:00');
        const last = new Date(end + 'T00:00:00');
        while (cursor <= last) {
          const next = new Date(cursor);
          next.setDate(next.getDate() + 29);
          if (next > last) next.setTime(last.getTime());
          out.push([cursor.toISOString().slice(0, 10), next.toISOString().slice(0, 10)]);
          cursor = new Date(next);
          cursor.setDate(cursor.getDate() + 1);
        }
        return out;
      };
      const accountSettleSetting = await get('/v1/account/accountSettleSettingInfo');
      const accountBase = await get('/v1/account/poiAccountBaseInfo');
      const accountSimple = await get('/v1/account/simpleInfo', { beginDate: from, endDate: to, pageNo: 1, pageSize: 100 });
      const billTypes = await get('/v2/billDownload/getBillType');
      const settleSettings = await get('/v1/billDownload/getSettleSettingList');
      const poiList = await get('/v1/billDownload/getPoiList');
      const downloads = await get('/v1/billDownload/getBillDownloadList', { pageNo: 1, pageSize: 100 });
      const downloadsV2 = await get('/v2/billDownload/getBillDownloadList', { template: -1, pageNo: 1, pageSize: 100 });
      const invoice = await get('/v1/invoice', { pageNo: 1, pageSize: 100 });
      const statsBill = await get('/v1/statistics/poiMonthsBillOverview', { startDate: from, endDate: to });
      const statsDailyIncome = await get('/v1/statistics/poiDailyIncomeList', { startDate: from, endDate: to });
      const statsDailyCommission = await get('/v1/statistics/poiDailyCommissionList', { startDate: from, endDate: to });
      const statsMonthsIncome = await get('/v1/statistics/poiMonthsIncomeOverview', { startMonth: from.slice(0, 7), endMonth: to.slice(0, 7) });
      const todayBill = await get('/v1/poiSettleBill/todayBillCharge', { dailyBillDate: to });
      const recentUnfinish = await get('/v1/poiSettleBill/recentUnfinishBillCharge');
      const bills = [];
      const billMeta = [];
      for (let pageNo = 1; pageNo <= 20; pageNo += 1) {
        const json = await get('/v1/poiSettleBill/settleBillList', { pageNo, pageSize: 100, effective: 0 });
        const data = json?.data || {};
        billMeta.push({ pageNo, unSettled: (data.unSettledBills || []).length, settled: (data.settledBills || []).length, settledBillCount: data.settledBillCount });
        bills.push(data);
        if ((data.settledBills || []).length === 0 || bills.reduce((sum, item) => sum + (item.settledBills || []).length, 0) >= Number(data.settledBillCount || 0)) break;
      }
      const accountFlows = [];
      const flowMeta = [];
      for (const [start, end] of chunk(from, to)) {
        for (let pageNo = 1; pageNo <= 20; pageNo += 1) {
          const json = await get('/v1/accountFlow/poiMainAccountFlows', { beginDate: start, endDate: end, pageNo, pageSize: 100 });
          const data = json?.data || {};
          const list = Array.isArray(data.flowList) ? data.flowList : [];
          accountFlows.push(...list);
          flowMeta.push({ start, end, pageNo, count: list.length, pageCount: data.pageCount });
          if (list.length < 100 || pageNo >= Number(data.pageCount || 1)) break;
        }
      }
      return {
        store: { id: ${JSON.stringify(storeId)}, name: ${JSON.stringify(store.name)}, wmPoiId, platformStoreId: wmPoiId, brandName: ${JSON.stringify(store.brandName || '')}, physicalStoreId: ${JSON.stringify(store.physicalStoreId || '')} },
        range: { from, to },
        fetchedAt: new Date().toISOString(),
        accountSettleSetting: accountSettleSetting?.data || null,
        accountBase: accountBase?.data || null,
        accountSimple: accountSimple?.data || null,
        billTypes: billTypes?.data || null,
        settleSettings: settleSettings?.data || null,
        poiList: poiList?.data || null,
        downloads: downloads?.data || null,
        downloadsV2: downloadsV2?.data || null,
        invoice: invoice?.data || null,
        financeStats: {
          bill: statsBill?.data || null,
          dailyIncome: statsDailyIncome?.data || null,
          dailyCommission: statsDailyCommission?.data || null,
          monthsIncome: statsMonthsIncome?.data || null,
        },
        todayBill: todayBill?.data || null,
        recentUnfinish: recentUnfinish?.data || null,
        billPages: bills,
        billMeta,
        accountFlows,
        flowMeta,
        errors,
      };
    })()`
    const response = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 180000 })
    const value = response?.result?.value ?? response?.result?.result?.value
    if (!value) throw new UserError('财务接口没有返回数据：' + JSON.stringify(response).slice(0, 300))
    const pendingBills = []
    const settledBills = []
    const seen = new Set()
    for (const page of value.billPages || []) {
      for (const bill of page.unSettledBills || []) {
        const key = 'p|' + bill.settleBillStartDate + '|' + bill.settleBillEndDate + '|' + bill.totalAmount
        if (!seen.has(key)) { seen.add(key); pendingBills.push(bill) }
      }
      for (const bill of page.settledBills || []) {
        const key = 's|' + bill.settleBillStartDate + '|' + bill.settleBillEndDate + '|' + bill.totalAmount
        if (!seen.has(key)) { seen.add(key); settledBills.push(bill) }
      }
    }
    const dailyRows = []
    for (const bill of [...pendingBills, ...settledBills]) {
      for (const daily of bill.dailyBills || []) dailyRows.push({ ...daily, settleBillStartDate: bill.settleBillStartDate, settleBillEndDate: bill.settleBillEndDate, settleState: bill.settleState, withdrawStatus: bill.withdrawStatus, withdrawStatusDesc: bill.withdrawStatusDesc, accountSuccessTime: bill.accountSuccessTime, tag: bill.tag })
    }
    const flatten = (row, prefix = '') => {
      const out = {}
      for (const [key, value] of Object.entries(row || {})) {
        const name = prefix ? prefix + '.' + key : key
        if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(out, flatten(value, name))
        else out[name] = Array.isArray(value) ? JSON.stringify(value) : value
      }
      return out
    }
    const flowRows = (value.accountFlows || []).map((row) => flatten(row))
    const platformRows = (value.downloadsV2?.taskList || []).map((row) => flatten(row))
    const invoiceSource = value.invoice?.list || value.invoice?.invoiceList || value.invoice?.records || value.invoice?.dataList || []
    const invoiceRows = (Array.isArray(invoiceSource) ? invoiceSource : []).map((row) => flatten(row))
    const statsDailyIncomeRows = Array.isArray(value.financeStats?.dailyIncome) ? value.financeStats.dailyIncome.map((row) => flatten(row)).filter((row) => Object.keys(row).length > 0) : []
    const statsDailyCommissionRows = Array.isArray(value.financeStats?.dailyCommission) ? value.financeStats.dailyCommission.map((row) => flatten(row)) : []
    const statsMonthsIncomeRows = Array.isArray(value.financeStats?.monthsIncome) ? value.financeStats.monthsIncome.map((row) => flatten(row)) : []
    const statsBillRows = value.financeStats?.bill ? [flatten(value.financeStats.bill)] : []
    const csv = (headers, rows) => {
      const escape = (value) => {
        const text = value === null || value === undefined ? '' : String(value)
        return /[",\n\r]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
      }
      return '\ufeff' + [headers.join(','), ...rows.map((row) => headers.map((key) => escape(row[key])).join(','))].join('\r\n') + '\r\n'
    }
    const writeRows = async (file, rows) => {
      const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))]
      await fsp.writeFile(file, csv(headers.length ? headers : ['无数据'], rows), 'utf8')
    }
    const settlementHeaders = ['settleState', 'settleBillStartDate', 'settleBillEndDate', 'settleDate', 'totalAmountCent', 'totalAmountYuan', 'withdrawStatus', 'withdrawStatusDesc', 'accountSuccessTime', 'tag']
    const dailyHeaders = ['settleBillStartDate', 'settleBillEndDate', 'settleState', 'dailyBillDate', 'dailyBillAmountCent', 'dailyBillAmountYuan', 'settleDate', 'today', 'withdrawStatus', 'withdrawStatusDesc']
    const flowHeaders = [...new Set(flowRows.flatMap((row) => Object.keys(row)))]
    const withYuan = (row) => {
      const out = { ...row }
      if ('totalAmount' in row) { out.totalAmountCent = Number(row.totalAmount || 0); out.totalAmountYuan = out.totalAmountCent / 100 }
      if ('dailyBillAmount' in row) { out.dailyBillAmountCent = Number(row.dailyBillAmount || 0); out.dailyBillAmountYuan = out.dailyBillAmountCent / 100 }
      return out
    }
    const settlementRows = [...pendingBills, ...settledBills].map(withYuan)
    const dailyCsvRows = dailyRows.map(withYuan)
    const flowCsvRows = flowRows.map((row) => ({ ...row, flowAmountYuan: Number(row.flowAmountCent || 0) / 100 }))
    const flowHeadersWithYuan = [...new Set([...flowHeaders, 'flowAmountYuan'])]
    const dir = path.join(this.dataDir, 'finance-exports', `${storeId}-${from}_${to}`)
    await fsp.mkdir(dir, { recursive: true })
    const files = {
      summary: path.join(dir, 'summary.json'),
      raw: path.join(dir, 'raw-finance.json'),
      settlement: path.join(dir, 'settlement-bills.csv'),
      settlementDaily: path.join(dir, 'settlement-daily.csv'),
      accountFlows: path.join(dir, 'account-flows.csv'),
      recentUnfinish: path.join(dir, 'recent-unfinished.csv'),
      platformRecords: path.join(dir, 'platform-export-records.csv'),
      invoices: path.join(dir, 'invoices.csv'),
      statsDailyIncome: path.join(dir, 'finance-stats-daily-income.csv'),
      statsDailyCommission: path.join(dir, 'finance-stats-daily-commission.csv'),
      statsMonthsIncome: path.join(dir, 'finance-stats-monthly-income.csv'),
      statsBillOverview: path.join(dir, 'finance-stats-bill-overview.csv'),
      readme: path.join(dir, 'README.md'),
    }
    const pendingCent = pendingBills.reduce((sum, bill) => sum + Number(bill.totalAmount || 0), 0)
    const settledCent = settledBills.reduce((sum, bill) => sum + Number(bill.totalAmount || 0), 0)
    const flowCent = flowRows.reduce((sum, row) => sum + Number(row.flowAmountCent || 0), 0)
    const flowInCent = flowRows.filter((row) => Number(row.flowAmountCent || 0) > 0).reduce((sum, row) => sum + Number(row.flowAmountCent || 0), 0)
    const flowOutCent = flowRows.filter((row) => Number(row.flowAmountCent || 0) < 0).reduce((sum, row) => sum + Number(row.flowAmountCent || 0), 0)
    const summary = {
      store: value.store,
      range: value.range,
      fetchedAt: value.fetchedAt,
      counts: {
        pendingBills: pendingBills.length,
        settledBills: settledBills.length,
        settlementDailyRows: dailyRows.length,
        accountFlows: flowRows.length,
        recentUnfinished: Array.isArray(value.recentUnfinish?.dataList) ? value.recentUnfinish.dataList.length : 0,
        platformExportRecords: platformRows.length,
        invoiceRecords: invoiceRows.length,
        statsDailyIncome: statsDailyIncomeRows.length,
        statsDailyCommission: statsDailyCommissionRows.length,
        statsMonthsIncome: statsMonthsIncomeRows.length,
      },
      amounts: {
        pendingAmount: pendingCent / 100,
        settledAmount: settledCent / 100,
        accountFlowNet: flowCent / 100,
        accountFlowIn: flowInCent / 100,
        accountFlowOut: flowOutCent / 100,
        walletBalance: Number(value.accountSettleSetting?.walletBalance || 0),
        mainBalance: Number(value.accountBase?.mainBalance || 0) / 100,
        adBalance: Number(value.accountBase?.adBalance || 0) / 100,
        depositBalance: Number(value.accountBase?.depositBalance || 0) / 100,
        simpleMainBalance: Number(value.accountSimple?.mainBalanceCent || 0) / 100,
      },
      accountSettleSetting: value.accountSettleSetting,
      todayBill: value.todayBill,
      recentUnfinish: value.recentUnfinish,
      billTypes: value.billTypes?.billTypeList || [],
      downloads: value.downloads,
      apiErrors: (value.errors || []).filter((item) => !item.expected),
      expectedEmpty: (value.errors || []).filter((item) => item.expected),
      files,
    }
    await fsp.writeFile(files.summary, JSON.stringify(summary, null, 2), 'utf8')
    await fsp.writeFile(files.raw, JSON.stringify(value, null, 2), 'utf8')
    await fsp.writeFile(files.settlement, csv(settlementHeaders, settlementRows), 'utf8')
    await fsp.writeFile(files.settlementDaily, csv(dailyHeaders, dailyCsvRows), 'utf8')
    await fsp.writeFile(files.accountFlows, csv(flowHeadersWithYuan, flowCsvRows), 'utf8')
    await fsp.writeFile(files.recentUnfinish, csv([...new Set((value.recentUnfinish?.dataList || []).flatMap((row) => Object.keys(row)))], value.recentUnfinish?.dataList || []), 'utf8')
    await writeRows(files.platformRecords, platformRows)
    await writeRows(files.invoices, invoiceRows)
    await writeRows(files.statsDailyIncome, statsDailyIncomeRows)
    await writeRows(files.statsDailyCommission, statsDailyCommissionRows)
    await writeRows(files.statsMonthsIncome, statsMonthsIncomeRows)
    await writeRows(files.statsBillOverview, statsBillRows)
    await fsp.writeFile(files.readme, [
      '# 财务/结算导出',
      '',
      '- 门店：' + store.name + '（' + wmPoiId + '）',
      '- 区间：' + from + ' 至 ' + to,
      '- 导出时间：' + value.fetchedAt,
      '',
      '## 文件',
      '- raw-finance.json：原始接口数据',
      '- settlement-bills.csv：待结算 + 已结算账单',
      '- settlement-daily.csv：结算账单的每日入账明细',
      '- account-flows.csv：账户余额流水',
      '- recent-unfinished.csv：最近未完成账单',
      '- platform-export-records.csv：平台异步账单导出记录',
      '- invoices.csv：发票数据',
      '- finance-stats-*.csv：财务统计日/月数据',
      '- summary.json：汇总 + 接口错误',
      '',
      '## 数据源',
      '- /finance/pc/api/mall/v1/poiSettleBill/settleBillList',
      '- /finance/pc/api/mall/v1/account/simpleInfo',
      '- /finance/pc/api/mall/v1/accountFlow/poiMainAccountFlows',
      '- /finance/pc/api/mall/v1/account/accountSettleSettingInfo',
      '- /finance/pc/api/mall/v1/account/poiAccountBaseInfo',
      '- /finance/pc/api/mall/v1/poiSettleBill/todayBillCharge',
      '- /finance/pc/api/mall/v1/poiSettleBill/recentUnfinishBillCharge',
      '- /finance/pc/api/mall/v2/billDownload/getBillType',
      '- /finance/pc/api/mall/v1/billDownload/getPoiList',
      '- /finance/pc/api/mall/v1/billDownload/getSettleSettingList',
      '- /finance/pc/api/mall/v2/billDownload/getBillDownloadList',
      '- /finance/pc/api/mall/v1/statistics/poiMonthsBillOverview',
      '- /finance/pc/api/mall/v1/statistics/poiDailyIncomeList',
      '- /finance/pc/api/mall/v1/statistics/poiDailyCommissionList',
      '- /finance/pc/api/mall/v1/statistics/poiMonthsIncomeOverview',
      '- /finance/pc/api/mall/v1/invoice',
      '',
    ].join('\n'), 'utf8')
    return {
      ok: true,
      store: value.store,
      range: value.range,
      counts: summary.counts,
      amounts: summary.amounts,
      apiErrors: summary.apiErrors,
      files,
    }
  }

  async financeExportAll(input = {}) {
    const requested = Array.isArray(input.storeIds) ? input.storeIds.map(String) : []
    const stores = this.listStores().filter((store) => store.platform === 'meituan' && (requested.length === 0 || requested.includes(store.id)))
    if (stores.length === 0) throw new UserError('没有可导出的美团门店')
    const now = new Date()
    const localDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(input.to || '')) ? String(input.to) : localDate(now)
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(input.from || '')) ? String(input.from) : to.slice(0, 4) + '-01-01'
    if (from > to) throw new UserError('from 不能晚于 to')
    const id = 'financejob-' + now.getTime() + '-' + Math.random().toString(36).slice(2, 8)
    const job = {
      id,
      status: 'queued',
      from,
      to,
      createdAt: now.getTime(),
      startedAt: 0,
      finishedAt: 0,
      total: stores.length,
      completed: 0,
      items: stores.map((store) => ({ storeId: store.id, storeName: store.name, platformStoreId: store.platformStoreId, status: 'queued', counts: null, amounts: null, files: null, error: '' })),
    }
    this.financeJobs.set(id, job)
    await this.saveFinanceJobs()
    this.runFinanceExportAll(job).catch(async (error) => {
      job.status = 'failed'
      job.error = error instanceof Error ? error.message : String(error)
      job.finishedAt = Date.now()
      await this.saveFinanceJobs()
    })
    return { job }
  }

  async runFinanceExportAll(job) {
    job.status = 'running'
    job.startedAt = Date.now()
    for (const item of job.items) {
      item.status = 'running'
      let startedHere = false
      try {
        const session = this.sessionFor(item.storeId)
        if (session.state !== 'running') {
          await this.startStore(item.storeId)
          startedHere = true
          await new Promise((resolve) => setTimeout(resolve, 1500))
        }
        const result = await this.financeExport({ storeId: item.storeId, from: job.from, to: job.to })
        item.status = 'succeeded'
        item.counts = result.counts
        item.amounts = result.amounts
        item.files = result.files
        item.apiErrors = result.apiErrors || []
      } catch (error) {
        item.status = 'failed'
        item.error = error instanceof Error ? error.message : String(error)
      } finally {
        if (startedHere) {
          try { await this.stopStore(item.storeId) } catch {}
        }
      }
      job.completed += 1
      await this.saveFinanceJobs()
    }
    job.finishedAt = Date.now()
    const failed = job.items.filter((item) => item.status === 'failed').length
    job.status = failed === 0 ? 'succeeded' : (failed === job.items.length ? 'failed' : 'partial')
    const completed = job.items.filter((item) => item.status === 'succeeded')
    job.totals = completed.reduce((sum, item) => {
      const amounts = item.amounts || {}
      const counts = item.counts || {}
      sum.pendingAmount += Number(amounts.pendingAmount || 0)
      sum.settledAmount += Number(amounts.settledAmount || 0)
      sum.accountFlowIn += Number(amounts.accountFlowIn || 0)
      sum.accountFlowOut += Number(amounts.accountFlowOut || 0)
      sum.accountFlows += Number(counts.accountFlows || 0)
      sum.platformExportRecords += Number(counts.platformExportRecords || 0)
      return sum
    }, { pendingAmount: 0, settledAmount: 0, accountFlowIn: 0, accountFlowOut: 0, accountFlows: 0, platformExportRecords: 0 })
    try {
      const dir = path.join(this.dataDir, 'finance-exports', `all-stores-${job.from}_${job.to}`)
      await fsp.mkdir(dir, { recursive: true })
      const summaryFile = path.join(dir, 'summary.json')
      const storesFile = path.join(dir, 'stores.csv')
      await fsp.writeFile(summaryFile, JSON.stringify({ job, totals: job.totals, stores: job.items }, null, 2), 'utf8')
      const headers = ['storeId', 'storeName', 'status', 'pendingAmount', 'settledAmount', 'accountFlows', 'platformExportRecords', 'error']
      const quote = (value) => '"' + String(value === undefined || value === null ? '' : value).replaceAll('"', '""') + '"'
      const rows = job.items.map((item) => [item.storeId, item.storeName, item.status, item.amounts?.pendingAmount, item.amounts?.settledAmount, item.counts?.accountFlows, item.counts?.platformExportRecords, item.error].map(quote).join(','))
      await fsp.writeFile(storesFile, '\ufeff' + [headers.join(','), ...rows].join('\r\n') + '\r\n', 'utf8')
      job.aggregateFiles = { summary: summaryFile, stores: storesFile }
    } catch (error) {
      job.aggregateError = error instanceof Error ? error.message : String(error)
    }
    await this.saveFinanceJobs()
    return job
  }

  financeExportAllStatus(id) {
    const job = this.financeJobs.get(String(id || ''))
    if (!job) throw new UserError('财务批量任务不存在')
    return { job }
  }

  financeExportAllList() {
    return { jobs: [...this.financeJobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20) }
  }

  async financeCreateExportTask(input = {}) {
    if (input.confirm !== true) throw new UserError('创建平台导出任务必须 confirm=true')
    const storeId = String(input.storeId || '').trim()
    const store = this.findStore(storeId)
    if (!store) throw new UserError('门店不存在：' + storeId)
    if (store.platform !== 'meituan') throw new UserError('当前只支持美团门店')
    const from = String(input.from || '').trim()
    const to = String(input.to || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new UserError('from/to 必须是 YYYY-MM-DD')
    if (from > to) throw new UserError('from 不能晚于 to')
    const template = Number(input.template) || 70
    const billTypes = Array.isArray(input.billTypes) && input.billTypes.length > 0 ? input.billTypes.map(Number).filter(Boolean) : [71, 72, 73, 74, 75]
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') await this.startStore(storeId)
    if (!String(session.currentUrl || '').includes('shangoue.meituan.com')) {
      await session.navigate('https://shangoue.meituan.com/#/page/finance/pc#/downloads')
      await new Promise((resolve) => setTimeout(resolve, 2500))
    }
    const params = new URLSearchParams({
      wmPoiId: String(store.platformStoreId || ''),
      beginDate: from,
      endDate: to,
      template: String(template),
      billTypeList: billTypes.join(','),
      yodaReady: 'h5',
      csecplatform: '4',
      csecversion: '4.3.0',
    }).toString()
    const expression = `(async () => {
      const res = await fetch('/finance/pc/api/mall/v2/billDownload/createBillExportTask?${params}', { credentials: 'include' });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch (error) { json = { notJson: text.slice(0, 300) }; }
      return { status: res.status, json };
    })()`
    const response = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
    const value = response?.result?.value ?? response?.result?.result?.value
    const json = value?.json || null
    return {
      ok: Number(json?.code) === 0,
      store: { id: storeId, name: store.name, wmPoiId: String(store.platformStoreId || '') },
      range: { from, to },
      template,
      billTypes,
      taskNo: Number(json?.data?.taskNo) || 0,
      code: json?.code,
      message: json?.msg || '',
      httpStatus: value?.status,
      note: '任务创建后需到下载专区轮询；taskUrl 生成后可下载平台 Excel/CSV',
    }
  }

  async productTagStructurePreflight(input = {}) {
    const storeId = String(input.storeId || '').trim()
    if (!storeId) throw new UserError('storeId 必填')
    const action = String(input.action || '')
    if (!['create-root', 'create-child', 'rename', 'delete', 'sort'].includes(action)) throw new UserError('不支持的分类结构动作')
    const tags = this.productStore.listTags(storeId)
    const byId = new Map(tags.map(tag => [String(tag.id), tag]))
    const blockers = []
    const links = this.productStore.listProductTagLinks(storeId)
    const linkCount = id => links.filter(link => String(link.tagId) === String(id)).length
    let before = null
    let after = null
    if (action === 'create-root') {
      const name = String(input.name || '').trim()
      if (!name) blockers.push('分类名不能为空')
      if (tags.filter(tag => Number(tag.parentId) === 0).length >= 25) blockers.push('一级分类已达上限 25（含未分类）')
      if (tags.some(tag => tag.name === name)) blockers.push('同级已有同名分类：' + name)
      after = { name, parentId: 0, level: 1 }
    } else if (action === 'create-child') {
      const parent = byId.get(String(input.parentId || ''))
      const name = String(input.name || '').trim()
      if (!parent) blockers.push('父分类不存在')
      if (!name) blockers.push('分类名不能为空')
      if (tags.some(tag => String(tag.parentId) === String(input.parentId || '') && tag.name === name)) blockers.push('同级已有同名分类：' + name)
      after = { name, parentId: Number(input.parentId) || 0, level: 2 }
    } else if (action === 'rename') {
      const tag = byId.get(String(input.tagId || ''))
      const name = String(input.name || '').trim()
      if (!tag) blockers.push('分类不存在')
      if (!name) blockers.push('分类名不能为空')
      if (tags.some(item => item.id !== tag?.id && item.parentId === tag?.parentId && item.name === name)) blockers.push('同级已有同名分类：' + name)
      before = tag || null
      after = { name }
    } else if (action === 'delete') {
      const tag = byId.get(String(input.tagId || ''))
      if (!tag) blockers.push('分类不存在')
      const count = tag ? linkCount(tag.id) : 0
      if (count > 0) blockers.push('该分类仍有 ' + count + ' 条商品关联，删除前必须为 0')
      if (count === 0 && input.confirmOperational !== true) blockers.push('0 商品分类可能是运营位，需要 confirmOperational=true')
      before = tag ? { ...tag, linkCount: count } : null
    } else if (action === 'sort') {
      const ids = Array.isArray(input.tagIds) ? input.tagIds.map(String) : []
      if (ids.length === 0) blockers.push('tagIds 不能为空')
      for (const id of ids) if (!byId.has(id)) blockers.push('分类不存在：' + id)
      before = ids.map(id => byId.get(id)).filter(Boolean)
      after = { tagIds: ids }
    }
    return { dryRun: true, storeId, action, feasible: blockers.length === 0, blockers, before, after, gates: ['G-CAT-DELETE-ZERO', 'G-CAT-EMPTY-OPERATIONAL', 'G-CAT-ROOT-LIMIT', 'G-CAT-SUBTAGS-APPEND'] }
  }

  async productTagTree(storeId) {    let tags = this.productStore.listTags(storeId)
    if (tags.length === 0) {
      const fetched = await this.readStoreProductTags(storeId)
      tags = this.productStore.listTags(storeId).length ? this.productStore.listTags(storeId) : fetched
    }
    const links = this.productStore.listProductTagLinks(storeId)
    const byTag = new Map()
    for (const link of links) {
      if (!byTag.has(link.tagId)) byTag.set(link.tagId, new Set())
      byTag.get(link.tagId).add(Number(link.spuId))
    }
    const enriched = tags.map(tag => {
      const ids = this.productStore.tagDescendantIds(storeId, tag.id)
      const spus = new Set()
      for (const id of ids) for (const spuId of byTag.get(id) || []) spus.add(spuId)
      return { ...tag, linkedCount: spus.size }
    })
    return { storeId, tags: enriched, links }
  }

  async buildStoreTagEntry(storeId, tagName) {
    const tree = await this.productTagTree(storeId)
    const tags = Array.isArray(tree.tags) ? tree.tags : []
    const byId = new Map(tags.map(tag => [Number(tag.id), tag]))
    const leaf = tags.find(tag => String(tag.name) === String(tagName))
    if (!leaf) throw new UserError('店内分类不存在：' + tagName)
    const chain = []
    let current = leaf
    let guard = 0
    while (current && guard < 10) {
      chain.unshift(current)
      current = current.parentId ? byId.get(Number(current.parentId)) : null
      guard += 1
    }
    const idPath = chain.map(node => Number(node.id))
    const namePath = chain.map(node => String(node.name))
    const makeTag = (node, isLeaf) => ({
      tagId: { id: Number(node.id), code: '' },
      name: String(node.name),
      parentId: { id: Number(node.parentId) || 0, code: null },
      level: Number(node.level) || 1,
      isLeaf: isLeaf ? 1 : 0,
      topProp: { topFlag: 0, timeZone: isLeaf ? '' : '0' },
      tagSort: { sequence: 0, sortType: 0, tagToTop: 0 },
      productSort: { sortType: 0, topProductCount: 0 },
      tagPath: isLeaf ? { idPath, namePath } : null,
      id: Number(node.id),
      sequence: 0,
      code: '',
      parentName: isLeaf && chain.length > 1 ? String(chain[chain.length - 2].name) : '',
      nodePath: isLeaf ? namePath.join(',') : '',
      parentBasicTagId: Number(node.parentId) || 0,
      parentTagCode: '',
      productSmartSortOpen: true,
      smartSort: false,
    })
    return {
      tag: makeTag(leaf, true),
      tagPath: chain.map(node => makeTag(node, false)),
      tagRelSeq: 0,
      spuToTop: 0,
      productId: null,
    }
  }

  async syncStoreTagLinks(storeId) {
    const tags = this.productStore.listTags(storeId)
    if (tags.length === 0) throw new UserError('请先同步 TagTree')
    const poiId = String(this.findStore(storeId)?.platformStoreId || '').trim()
    if (!poiId) throw new UserError('缺少平台门店 ID')
    const links = []
    const seen = new Set()
    for (const tag of tags.slice(0, 120)) {
      for (let page = 1; page <= 20; page += 1) {
        const response = await this.postStoreProductForm(storeId, '/reuse/sc/product/retail/r/searchListPageNew', {
          wmPoiId: poiId, needTag: 1, needCount: 1, needCombinationSpu: 2, brandId: 0, tagId: tag.id,
          searchWord: '', state: 0, saleStatus: 0, limitSale: 0, noStockAutoClear: -1, stockState: 0,
          minMonthSale: -1, maxMonthSale: -1, sellState: 0, minPrice: -1, maxPrice: -1, productProblem: 0,
          tabStatus: 0, sortType: 0, pageSize: 50, pageNum: page, productProblems: '',
        })
        if (Number(response.json?.code) !== 0) break
        const products = Array.isArray(response.json?.data?.productList) ? response.json.data.productList : []
        for (const product of products) {
          const spuId = Number(product.id || product.spuId) || 0
          if (!spuId) continue
          const skus = Array.isArray(product.skus) && product.skus.length > 0 ? product.skus : [{ id: product.skuId || 0 }]
          for (const sku of skus) {
            const skuId = Number(sku.id || sku.skuId) || 0
            const key = spuId + ':' + skuId + ':' + tag.id
            if (seen.has(key)) continue
            seen.add(key)
            links.push({ spuId, skuId, tagId: Number(tag.id) })
          }
        }
        if (products.length < 50) break
      }
    }
    const saved = this.productStore.replaceTagLinks(storeId, links)
    return { storeId, tags: tags.length, links: saved.links }
  }

  async refreshProductsByItems(storeId, items) {
    const skuIds = new Set((items || []).map(item => Number(item.skuId)).filter(Boolean))
    const spuIds = [...new Set((items || []).map(item => Number(item.spuId)).filter(Boolean))]
    const details = new Map()
    for (let index = 0; index < spuIds.length; index += 4) {
      const chunk = spuIds.slice(index, index + 4)
      const results = await Promise.all(chunk.map(async spuId => {
        try { return { spuId, detail: await this.readProductDetail(storeId, spuId) } } catch (error) { return { spuId, error: error instanceof Error ? error.message : String(error) } }
      }))
      for (const item of results) details.set(item.spuId, item)
    }
    let payload = null
    try {
      payload = JSON.parse(await fsp.readFile(path.join(this.productDir, `${sanitizeCredentialId(storeId)}.json`), 'utf8'))
    } catch {}
    const actuals = new Map()
    for (const [spuId, info] of details) {
      if (!info.detail) {
        actuals.set(spuId, { error: info.error || '详情刷新失败' })
        continue
      }
      const vo = info.detail?.data?.uniProductVo || {}
      const skus = Array.isArray(vo.skus) ? vo.skus.map(raw => {
        const sku = raw?.productSku || raw
        return {
          id: Number(sku?.productSkuId?.id || sku?.id || 0),
          spec: String(sku?.spec || ''),
          price: Number(sku?.productSkuPrice?.price ?? sku?.price) || 0,
          stock: Number(sku?.productSkuStock?.stock ?? sku?.stock) || 0,
          upcCode: String(sku?.productSkuId?.upcCode || sku?.upcCode || ''),
          sourceFoodCode: String(sku?.productSkuId?.sourceFoodCode || sku?.sourceFoodCode || ''),
          sellStatus: Number(sku?.sellStatus || 0),
        }
      }) : []
      actuals.set(spuId, { vo, skus })
      if (payload) {
        const product = (payload.products || []).find(item => Number(item.id) === Number(spuId))
        if (product) {
          const first = skus[0]
          const selectedSku = skus.find(sku => skuIds.has(sku.id))
          product.sellStatus = Number(vo.sellStatus) || 0
          product.skus = skus
          if (product.skuId && selectedSku && Number(product.skuId) === Number(selectedSku.id)) {
            product.price = selectedSku.price
            product.stock = selectedSku.stock
          } else if (first && !product.skuId) {
            product.price = first.price
            product.stock = first.stock
          }
          product.skuCount = skus.length
        }
      }
    }
    if (payload) {
      await fsp.writeFile(path.join(this.productDir, `${sanitizeCredentialId(storeId)}.json`), JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
    }
    return { count: spuIds.length, actuals, errors: [...details.values()].filter(item => item.error).map(item => ({ spuId: item.spuId, message: item.error })) }
  }

  async verifyTagWrite(tagName, mode, items) {
    const storeIds = [...new Set((items || []).map(item => String(item.storeId || '')).filter(Boolean))]
    const inspections = new Map()
    for (const storeId of storeIds) {
      const storeItems = (items || []).filter(item => String(item.storeId) === storeId)
      const uniqueSpus = [...new Set(storeItems.map(item => String(item.spuId || '')).filter(Boolean))]
      for (let index = 0; index < uniqueSpus.length; index += 4) {
        const chunk = uniqueSpus.slice(index, index + 4)
        const results = await Promise.all(chunk.map(async spuId => {
          try { return { spuId, data: await this.inspectProductTags(storeId, spuId) } } catch (error) { return { spuId, error: error instanceof Error ? error.message : String(error) } }
        }))
        for (const item of results) inspections.set(`${storeId}|${item.spuId}`, item)
      }
    }
    const checked = (items || []).map(item => {
      const info = inspections.get(`${item.storeId}|${item.spuId}`)
      const names = info && !info.error && info.data ? info.data.tags.map(tag => tag.name) : []
      const present = names.includes(tagName)
      const ok = info && !info.error ? (mode === 'remove' ? !present : present) : false
      return {
        storeId: item.storeId,
        spuId: item.spuId,
        skuId: item.skuId,
        expected: { tag: tagName, mode },
        actual: names,
        ok,
        message: info?.error || '',
      }
    })
    const snapshots = storeIds.map(storeId => ({ storeId, ok: ![...inspections.values()].some(item => item.error && String(item.spuId) && (items || []).some(row => String(row.storeId) === storeId && String(row.spuId) === String(item.spuId))), mode: 'detail', count: new Set((items || []).filter(item => String(item.storeId) === storeId).map(item => item.spuId)).size }))
    return { checked, okCount: checked.filter(item => item.ok).length, failed: checked.filter(item => !item.ok), snapshots }
  }

  async verifyBatchWrite(action, value, items) {
    if (!['price', 'stock', 'shelf'].includes(action)) return null
    let last = null
    // 平台保存成功后读模型有短暂延迟，单次立即读回容易把成功误判成失败。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await sleep(900 + attempt * 600)
      const storeIds = [...new Set((items || []).map(item => String(item.storeId || '')).filter(Boolean))]
      const refreshed = new Map()
      const snapshots = []
      for (const storeId of storeIds) {
        try {
          const storeItems = (items || []).filter(item => String(item.storeId) === storeId)
          const result = await this.refreshProductsByItems(storeId, storeItems)
          refreshed.set(storeId, result)
          snapshots.push({ storeId, ok: result.errors.length === 0, count: result.count, mode: 'incremental', errors: result.errors })
        } catch (error) {
          snapshots.push({ storeId, ok: false, mode: 'incremental', message: error instanceof Error ? error.message : String(error) })
        }
      }
      const checked = []
      for (const item of items || []) {
        const storeResult = refreshed.get(String(item.storeId))
        const info = storeResult?.actuals?.get(Number(item.spuId))
        let actual = null
        if (info && !info.error) {
          const sku = info.skus.find(candidate => Number(candidate.id) === Number(item.skuId)) || info.skus[0]
          actual = action === 'price' ? sku?.price ?? null : action === 'stock' ? sku?.stock ?? null : Number(info.vo?.sellStatus ?? null)
        }
        checked.push({
          storeId: item.storeId,
          spuId: item.spuId,
          skuId: item.skuId,
          expected: value,
          actual,
          ok: actual != null && Number(actual) === Number(value),
        })
      }
      last = { checked, okCount: checked.filter(item => item.ok).length, failed: checked.filter(item => !item.ok), snapshots, attempt: attempt + 1 }
      if (last.failed.length === 0) return last
    }
    return last
  }

  async batchProductWrite(action, value, items = [], options = {}) {
    if (options.allowDuringKill !== true) await this.assertWritesAllowed()
    const list = Array.isArray(items) ? items.slice(0, 200) : []
    if (list.length === 0) throw new UserError('请选择商品')
    const beforeItems = []
    for (const item of list) {
      const snapshot = await this.snapshotProduct(String(item.storeId || ''), Number(item.skuId) || 0)
      if (snapshot) beforeItems.push(snapshot)
    }
    if (!['price', 'stock', 'shelf', 'tag'].includes(action)) throw new UserError('不支持的批量操作')
    if (action === 'tag') {
      const tagName = String(value || '').trim()
      if (!tagName) throw new UserError('标签名称不能为空')
      const mode = options.mode === 'replace' ? 'replace' : options.mode === 'remove' ? 'remove' : 'add'
      const opType = mode === 'replace' ? 2 : mode === 'remove' ? 3 : 1
      const byStore = new Map()
      for (const item of list) {
        const storeId = String(item.storeId || '')
        if (!storeId) continue
        if (!byStore.has(storeId)) byStore.set(storeId, [])
        byStore.get(storeId).push(item)
      }
      const results = []
      for (const [storeId, storeItems] of byStore) {
        try {
          const tags = await this.readStoreProductTags(storeId)
          const tag = tags.find(item => item.name === tagName)
          if (!tag) {
            results.push({ storeId, ok: false, message: `标签不存在：${tagName}`, count: storeItems.length })
            continue
          }
          const spuIds = [...new Set(storeItems.map(item => Number(item.spuId) || 0).filter(Boolean))].join(',')
          const skuIds = [...new Set(storeItems.map(item => Number(item.skuId) || 0).filter(Boolean))].join(',')
          const response = await this.postStoreProductForm(storeId, '/reuse/sc/product/retail/w/batchUpdateMultiTag', {
            tagCat: 0, spuIds, skuIds, opTab: 0, wmPoiId: this.findStore(storeId).platformStoreId || '', tagIds: String(tag.id), opType,
          })
          results.push({ storeId, ok: Number(response.json?.code) === 0, message: response.json?.msg || '', count: storeItems.length, tagId: tag.id, mode })
        } catch (error) {
          results.push({ storeId, ok: false, message: error instanceof Error ? error.message : String(error), count: storeItems.length })
        }
      }
      await new Promise(resolve => setTimeout(resolve, 1800))
      const verification = await this.verifyTagWrite(tagName, mode, list)
      const result = { action, value: tagName, mode, results, okCount: results.filter(item => item.ok).length, count: list.length, verification }
      await this.appendProductWriteLog({ action: 'tag', value: tagName, mode, beforeItems, results, okCount: result.okCount, count: result.count, verification })
      return result
    }    if (action === 'price') {
      const price = Number(value)
      if (!Number.isFinite(price) || price <= 0) throw new UserError('价格必须大于 0')
      const results = []
      for (const item of list) {
        const storeId = String(item.storeId || '')
        const skuId = Number(item.skuId) || 0
        if (!storeId || !skuId) {
          results.push({ storeId, spuId: item.spuId || 0, skuId, ok: false, message: '缺少 SKU' })
          continue
        }
        try {
          const response = await this.postStoreProductForm(storeId, '/reuse/sc/product/retail/w/updatePrice', {
            editSource: 1, skuId, wmPoiId: this.findStore(storeId).platformStoreId || '', price,
          })
          results.push({ storeId, spuId: item.spuId || 0, skuId, ok: Number(response.json?.code) === 0, message: response.json?.msg || '', status: response.status })
        } catch (error) {
          results.push({ storeId, spuId: item.spuId || 0, skuId, ok: false, message: error instanceof Error ? error.message : String(error) })
        }
      }
      const verification = await this.verifyBatchWrite('price', price, list)
      const result = { action, value: price, results, okCount: results.filter(item => item.ok).length, count: results.length, verification }
      await this.appendProductWriteLog({ action: 'price', value: price, beforeItems, results, okCount: result.okCount, count: result.count, verification })
      return result
    }
    const numeric = action === 'stock' ? Number(value) : Number(value)
    if (action === 'stock' && (!Number.isFinite(numeric) || numeric < 0 || numeric > 99999)) throw new UserError('库存必须在 0–99999')
    if (action === 'shelf' && numeric !== 0 && numeric !== 1) throw new UserError('上下架值必须是 0 或 1')
    const byStore = new Map()
    for (const item of list) {
      const storeId = String(item.storeId || '')
      if (!storeId) continue
      if (!byStore.has(storeId)) byStore.set(storeId, [])
      byStore.get(storeId).push(item)
    }
    const results = []
    for (const [storeId, storeItems] of byStore) {
      const spuIds = [...new Set(storeItems.map(item => Number(item.spuId) || 0).filter(Boolean))].join(',')
      const skuIds = [...new Set(storeItems.map(item => Number(item.skuId) || 0).filter(Boolean))].join(',')
      try {
        let response
        if (action === 'stock') {
          response = await this.postStoreProductForm(storeId, '/reuse/sc/product/retail/w/batchUpdateSkuStockWithSpu', {
            editSource: 1, productSkuIds: skuIds, productSpuIds: spuIds, wmPoiId: this.findStore(storeId).platformStoreId || '', packageConfirmFlag: false, stock: numeric,
          })
        } else {
          response = await this.postStoreProductForm(storeId, '/reuse/sc/product/retail/w/batchSetSellStatusWithSpecificErrorInfo', {
            editSource: 1, tagCat: 0, spuIds, skuIds, wmPoiId: this.findStore(storeId).platformStoreId || '', sellStatus: numeric, packageConfirmFlag: true, v2: 1, viewStyle: 0,
          })
        }
        results.push({ storeId, ok: Number(response.json?.code) === 0, message: response.json?.msg || '', count: storeItems.length, status: response.status })
      } catch (error) {
        results.push({ storeId, ok: false, message: error instanceof Error ? error.message : String(error), count: storeItems.length })
      }
    }
    const verification = await this.verifyBatchWrite(action, numeric, list)
    const result = { action, value: numeric, results, okCount: results.filter(item => item.ok).length, count: list.length, verification }
    await this.appendProductWriteLog({ action, value: numeric, beforeItems, results, okCount: result.okCount, count: result.count, verification })
    return result
  }

  async snapshotProduct(storeId, skuId) {
    try {
      const payload = JSON.parse(await fsp.readFile(path.join(this.productDir, `${sanitizeCredentialId(storeId)}.json`), 'utf8'))
      const product = (payload.products || []).find(item => Number(item.skuId) === Number(skuId) || (item.skus || []).some(sku => Number(sku.id) === Number(skuId)))
      if (!product) return null
      return {
        storeId,
        spuId: product.id || 0,
        skuId,
        name: product.name || '',
        price: Number(product.price) || 0,
        stock: Number(product.stock) || 0,
        sellStatus: Number(product.sellStatus) || 0,
        shelfApiValue: Number(product.sellStatus) === 0 ? 0 : 1,
      }
    } catch {
      return null
    }
  }

  async appendProductWriteLog(entry) {
    let tasks = []
    try {
      const raw = JSON.parse(await fsp.readFile(this.productWriteLogFile, 'utf8'))
      tasks = Array.isArray(raw) ? raw : raw && Array.isArray(raw.logs) ? raw.logs : []
    } catch {}
    const log = { id: `pw-${now()}-${Math.random().toString(36).slice(2, 8)}`, at: now(), rolledBack: false, ...entry }
    tasks = [log, ...tasks].slice(0, 100)
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.productWriteLogFile, JSON.stringify({ version: 1, logs: tasks }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return log
  }

  async loadProductWriteLogs() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productWriteLogFile, 'utf8'))
      return (Array.isArray(raw) ? raw : raw && Array.isArray(raw.logs) ? raw.logs : []).slice(0, 100)
    } catch {
      return []
    }
  }

  async rollbackProductWrite(id) {
    const logs = await this.loadProductWriteLogs()
    const log = logs.find(item => item.id === id)
    if (!log) throw new UserError('写入记录不存在')
    if (log.rolledBack) throw new UserError('该记录已回滚')
    if (log.action === 'tag') throw new UserError('标签写暂不支持回滚')
    const beforeItems = Array.isArray(log.beforeItems) ? log.beforeItems : []
    if (beforeItems.length === 0) throw new UserError('该记录没有可回滚的原值')
    const results = []
    if (log.action === 'price') {
      for (const item of beforeItems) {
        try {
          const response = await this.postStoreProductForm(item.storeId, '/reuse/sc/product/retail/w/updatePrice', {
            editSource: 1, skuId: item.skuId, wmPoiId: this.findStore(item.storeId).platformStoreId || '', price: item.price,
          })
          results.push({ storeId: item.storeId, skuId: item.skuId, ok: Number(response.json?.code) === 0, message: response.json?.msg || '' })
        } catch (error) {
          results.push({ storeId: item.storeId, skuId: item.skuId, ok: false, message: error instanceof Error ? error.message : String(error) })
        }
      }
    } else {
      const group = new Map()
      for (const item of beforeItems) {
        const key = `${item.storeId}|${log.action === 'stock' ? item.stock : item.shelfApiValue}`
        if (!group.has(key)) group.set(key, { storeId: item.storeId, value: log.action === 'stock' ? item.stock : item.shelfApiValue, items: [] })
        group.get(key).items.push(item)
      }
      for (const bucket of group.values()) {
        try {
          const spuIds = [...new Set(bucket.items.map(item => Number(item.spuId) || 0).filter(Boolean))].join(',')
          const skuIds = [...new Set(bucket.items.map(item => Number(item.skuId) || 0).filter(Boolean))].join(',')
          const response = log.action === 'stock'
            ? await this.postStoreProductForm(bucket.storeId, '/reuse/sc/product/retail/w/batchUpdateSkuStockWithSpu', {
                editSource: 1, productSkuIds: skuIds, productSpuIds: spuIds, wmPoiId: this.findStore(bucket.storeId).platformStoreId || '', packageConfirmFlag: false, stock: bucket.value,
              })
            : await this.postStoreProductForm(bucket.storeId, '/reuse/sc/product/retail/w/batchSetSellStatusWithSpecificErrorInfo', {
                editSource: 1, tagCat: 0, spuIds, skuIds, wmPoiId: this.findStore(bucket.storeId).platformStoreId || '', sellStatus: bucket.value, packageConfirmFlag: true, v2: 1, viewStyle: 0,
              })
          results.push({ storeId: bucket.storeId, ok: Number(response.json?.code) === 0, message: response.json?.msg || '', count: bucket.items.length })
        } catch (error) {
          results.push({ storeId: bucket.storeId, ok: false, message: error instanceof Error ? error.message : String(error), count: bucket.items.length })
        }
      }
    }
    log.rolledBack = true
    log.rollbackAt = now()
    log.rollbackResults = results
    await fsp.writeFile(this.productWriteLogFile, JSON.stringify({ version: 1, logs }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { log, results, okCount: results.filter(item => item.ok).length, count: results.length }
  }

  async readProductDetail(storeId, spuId) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const store = session.store
    const expression = `(async () => {
      const res = await fetch('/reuse/sc/product/uniapi/product/uniDetail?yodaReady=h5&csecplatform=4&csecversion=4.3.0&wmPoiId=${encodeURIComponent(store.platformStoreId || '')}&spuId=${encodeURIComponent(spuId)}', { credentials: 'include' });
      let json = null; try { json = await res.json(); } catch {}
      return { status: res.status, json };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 30000 })
    const value = result && result.result ? result.result.value : null
    if (!value || !value.json) throw new UserError('商品详情接口无返回')
    try {
      const vo = value.json?.data?.uniProductVo
      if (vo) this.platformStore.capture({ platform: 'meituan', storeId, source: 'product.uniDetail', endpoint: '/reuse/sc/product/uniapi/product/uniDetail', entities: [{ entityType: 'product_detail', platformId: String(spuId), raw: vo }] })
    } catch (error) { log('platform product capture failed', error) }
    return value.json
  }

  async productPresalePreflight(storeId, spuId) {
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo || {}
    const saleType = Number(vo.saleType || 1)
    const shippingTimeX = String(vo.shippingTimeX || '')
    let presaleWindow = null
    try {
      const parsed = JSON.parse(shippingTimeX)
      if (Number(parsed?.code) === 2 && Array.isArray(parsed.value) && parsed.value.length >= 2) {
        presaleWindow = { start: String(parsed.value[0] || ''), end: String(parsed.value[1] || '') }
      }
    } catch {}
    const deliveryTime = Number(vo.deliveryTime || 0)
    const deliveryEndTime = Number(vo.deliveryEndTime || 0)
    const blockers = []
    if (saleType === 2) {
      if (!presaleWindow?.start || !presaleWindow?.end) blockers.push('缺少预售时间')
      if (!deliveryTime || !deliveryEndTime) blockers.push('缺少配送时间')
    }
    return {
      storeId,
      spuId,
      saleType,
      mode: saleType === 2 ? 'presale' : 'in-stock',
      shippingTimeX,
      presaleWindow,
      deliveryTime,
      deliveryEndTime,
      blockers,
      ready: saleType !== 2 || blockers.length === 0,
    }
  }

  async inspectProductTags(storeId, spuId) {
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo || {}
    const tags = Array.isArray(vo.tagList) ? vo.tagList.map(item => ({
      id: Number(item?.tag?.tagId?.id || item?.tagId?.id || item?.id || 0),
      name: String(item?.tag?.name || item?.name || ''),
    })).filter(item => item.id) : []
    const attributes = Array.isArray(vo.categoryAttr) ? vo.categoryAttr.map(attr => ({
      attrId: attr.attrId || attr.id || 0,
      name: attr.name || '',
      values: (attr.productPropValues || []).map(value => value.value).filter(Boolean),
    })) : []
    return { storeId, spuId, tags, attributes, rawKeys: Object.keys(vo).slice(0, 40) }
  }

  async verifyTagIdempotency(storeId, spuId) {
    const before = await this.inspectProductTags(storeId, spuId)
    if (before.tags.length === 0) return { ok: false, reason: '商品没有可验证的标签', before, after: before }
    const tag = before.tags[0]
    const response = await this.postStoreProductForm(storeId, '/reuse/sc/product/retail/w/batchUpdateMultiTag', {
      tagCat: 0, spuIds: String(spuId), skuIds: '', opTab: 0, wmPoiId: this.findStore(storeId).platformStoreId || '', tagIds: String(tag.id), opType: 1,
    })
    await new Promise(resolve => setTimeout(resolve, 1800))
    const after = await this.inspectProductTags(storeId, spuId)
    const beforeIds = before.tags.map(item => item.id).sort().join(',')
    const afterIds = after.tags.map(item => item.id).sort().join(',')
    return {
      ok: Number(response.json?.code) === 0 && beforeIds === afterIds,
      tag,
      response: { code: response.json?.code, msg: response.json?.msg, status: response.status },
      before,
      after,
      unchanged: beforeIds === afterIds,
    }
  }

  async loadProductApprovals() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productApprovalFile, 'utf8'))
      return (Array.isArray(raw) ? raw : raw && Array.isArray(raw.approvals) ? raw.approvals : []).slice(0, 100)
    } catch {
      return []
    }
  }

  async saveProductApprovals(approvals) {
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.productApprovalFile, JSON.stringify({ version: 1, approvals: approvals.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async appendArchive(file, key, items) {
    if (!Array.isArray(items) || items.length === 0) return
    let existing = []
    try {
      const raw = JSON.parse(await fsp.readFile(file, 'utf8'))
      existing = Array.isArray(raw?.[key]) ? raw[key] : []
    } catch {}
    await fsp.writeFile(file, JSON.stringify({ version: 1, [key]: [...items, ...existing].slice(0, 500) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async cleanupOffPolicyRecords() {
    const offApprovalIds = new Set()
    const approvals = await this.loadProductApprovals()
    const keepApprovals = []
    const archiveApprovals = []
    for (const approval of approvals) {
      const stores = approval.stores?.length ? approval.stores : (approval.items?.map(item => item.storeId).filter(Boolean) || [approval.storeId])
      const ids = [...new Set(stores.map(String).filter(Boolean))]
      if (ids.some(id => !this.isTestStore(id))) {
        archiveApprovals.push(approval)
        if (approval.id) offApprovalIds.add(approval.id)
      } else keepApprovals.push(approval)
    }
    await this.saveProductApprovals(keepApprovals)
    await this.appendArchive(this.productApprovalArchiveFile, 'approvals', archiveApprovals)

    const jobs = await this.loadProductBatchJobs()
    const keepJobs = []
    const archiveJobs = []
    for (const job of jobs) {
      const stores = job.stores?.length ? job.stores : (job.result?.matrix || []).map(item => item.storeId).filter(Boolean)
      if (stores.some(id => !this.isTestStore(String(id)))) archiveJobs.push(job)
      else keepJobs.push(job)
    }
    await this.saveProductBatchJobs(keepJobs)
    await this.appendArchive(this.productBatchJobArchiveFile, 'jobs', archiveJobs)

    let alerts = []
    try {
      const raw = JSON.parse(await fsp.readFile(this.alertFile, 'utf8'))
      alerts = Array.isArray(raw?.alerts) ? raw.alerts : []
    } catch {}
    const keepAlerts = []
    const archiveAlerts = []
    for (const alert of alerts) {
      const code = String(alert.code || '')
      const storeId = String(alert.context?.storeId || '')
      const approvalId = String(alert.context?.approvalId || '')
      if (code.startsWith('PRODUCT_') && ((storeId && !this.isTestStore(storeId)) || (approvalId && offApprovalIds.has(approvalId)))) archiveAlerts.push(alert)
      else keepAlerts.push(alert)
    }
    await fsp.writeFile(this.alertFile, JSON.stringify({ version: 1, alerts: keepAlerts }, null, 2), { encoding: 'utf8', mode: 0o600 })
    await this.appendArchive(this.alertArchiveFile, 'alerts', archiveAlerts)
    return { archived: { approvals: archiveApprovals.length, jobs: archiveJobs.length, alerts: archiveAlerts.length }, remaining: { approvals: keepApprovals.length, jobs: keepJobs.length, alerts: keepAlerts.length } }
  }

  async expireProductApprovals() {
    const approvals = await this.loadProductApprovals()
    let changed = false
    for (const approval of approvals) {
      if (approval.status === 'pending' && Number(approval.expiresAt) > 0 && Number(approval.expiresAt) < now()) {
        approval.status = 'expired'
        changed = true
      }
    }
    if (changed) await this.saveProductApprovals(approvals)
    return approvals
  }

  async loadProductBatchJobs() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.productBatchJobsFile, 'utf8'))
      const jobs = Array.isArray(raw?.jobs) ? raw.jobs : []
      for (const job of jobs) {
        const totals = job?.result?.totals
        if (!totals || !['succeeded', 'partial', 'failed'].includes(job.status)) continue
        const failed = Number(totals.failed) || 0
        const verified = Number(totals.verified) || 0
        job.status = failed > 0 ? (verified > 0 ? 'partial' : 'failed') : 'succeeded'
        if (job.status === 'failed' && !job.error) job.error = '写入全部失败'
      }
      return jobs
    } catch { return [] }
  }

  async saveProductBatchJobs(jobs) {
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.productBatchJobsFile, JSON.stringify({ version: 1, jobs: jobs.slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async startProductBatchJob(approvalId, requestedBy = 'agent') {
    const id = String(approvalId || '').trim()
    if (!id) throw new UserError('approvalId 必填')
    const approvals = await this.expireProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (approval.status !== 'pending') throw new UserError('审批请求已处理：' + approval.status)
    const jobs = await this.loadProductBatchJobs()
    const existing = jobs.find(job => job.approvalId === id && ['queued', 'running', 'succeeded'].includes(job.status))
    if (existing) return existing
    const job = {
      id: 'pbj-' + now() + '-' + Math.random().toString(36).slice(2, 6),
      approvalId: id,
      status: 'queued',
      action: approval.action || approval.kind,
      requestedBy: String(requestedBy || 'agent'),
      stores: [...new Set((approval.items || []).map(item => item.storeId))],
      itemCount: (approval.items || []).length,
      createdAt: now(),
      startedAt: 0,
      finishedAt: 0,
      error: '',
      result: null,
    }
    jobs.unshift(job)
    await this.saveProductBatchJobs(jobs)
    setTimeout(() => { this.runProductBatchJob(job.id).catch(() => {}) }, 0)
    return job
  }

  async runProductApprovalJob(approval) {
    switch (approval.kind) {
      case 'batch-sku': return this.approveProductBatchWrite(approval.id, { confirm: true })
      case 'tag-write': return this.approveProductTagWrite(approval.id, { confirm: true })
      case 'attribute-write': return this.approveProductAttributeWrite(approval.id, { confirm: true })
      case 'category-write': return this.approveProductCategoryWrite(approval.id, { confirm: true })
      case 'category-migrate': return this.approveProductCategoryMigrate(approval.id, { confirm: true })
      case 'title-write': return this.approveProductTitleWrite(approval.id, { confirm: true })
      case 'detail-write': return this.approveProductDetailWrite(approval.id, { confirm: true })
      case 'image-write': return this.approveProductImageWrite(approval.id, { confirm: true })
      default: throw new UserError('不支持的审批类型：' + approval.kind)
    }
  }

  async runProductBatchJob(id) {
    const jobs = await this.loadProductBatchJobs()
    const job = jobs.find(item => item.id === id)
    if (!job || !['queued', 'running'].includes(job.status)) return job
    job.status = 'running'
    job.startedAt = now()
    await this.saveProductBatchJobs(jobs)
    try {
      const approvals = await this.expireProductApprovals()
      const approval = approvals.find(item => item.id === job.approvalId)
      if (!approval) throw new UserError('审批请求不存在：' + job.approvalId)
      const result = await this.runProductApprovalJob(approval)
      const totals = result.totals || { total: 1, verified: result.verified ? 1 : 0, failed: result.verified ? 0 : 1 }
      job.status = Number(totals.failed) > 0 ? (Number(totals.verified) > 0 ? 'partial' : 'failed') : 'succeeded'
      job.result = { totals: totals || null, matrix: (result.matrix || []).slice(0, 200), verified: Number(totals.failed || 0) === 0 && Number(totals.verified || 0) > 0 }
      if (job.status === 'failed') job.error = (result.matrix || []).find(item => item.error)?.error || result.error || '写入全部失败'
    } catch (error) {
      job.status = 'failed'
      job.error = error instanceof Error ? error.message : String(error)
    }
    job.finishedAt = now()
    await this.saveProductBatchJobs(jobs)
    return job
  }

  async productBatchJobStatus(id) {
    const jobs = await this.loadProductBatchJobs()
    return jobs.find(item => item.id === id) || null
  }

  async loadContentBatchJobs() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.contentBatchJobsFile, 'utf8'))
      return Array.isArray(raw?.jobs) ? raw.jobs : []
    } catch { return [] }
  }

  async saveContentBatchJobs(jobs) {
    await fsp.writeFile(this.contentBatchJobsFile, JSON.stringify({ version: 1, jobs: (jobs || []).slice(0, 100) }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async createContentBatchJob(input = {}) {
    const rawItems = Array.isArray(input.items) ? input.items.slice(0, 50) : []
    if (rawItems.length === 0) throw new UserError('至少选择一个商品')
    const items = []
    for (const raw of rawItems) {
      const storeId = String(raw?.storeId || '').trim()
      const spuId = Number(raw?.spuId) || 0
      if (!storeId || !spuId) throw new UserError('storeId 和 spuId 必填')
      this.assertTestStore(storeId)
      const title = String(raw?.title || '').trim()
      if (title.length > 45) throw new UserError('标题不能超过 45 个字符')
      const tags = (Array.isArray(raw?.tags) ? raw.tags : []).slice(0, 10).map(item => ({
        name: String(item?.name || '').trim(),
        mode: item?.mode === 'remove' ? 'remove' : 'add',
      })).filter(item => item.name)
      const attributes = (Array.isArray(raw?.attributes) ? raw.attributes : []).slice(0, 20).map(item => ({
        name: String(item?.name || '').trim(),
        valueNames: (Array.isArray(item?.valueNames) ? item.valueNames : []).map(String).filter(Boolean),
      })).filter(item => item.name && item.valueNames.length > 0)
      const categoryId = Number(raw?.categoryId) || 0
      const categoryName = String(raw?.categoryName || '').trim()
      const imageUrl = String(raw?.imageUrl || '').trim()
      const detailText = String(raw?.detailText || '')
      const sellingPoint = String(raw?.sellingPoint || '').trim()
      if (sellingPoint.length > 15) throw new UserError('商品卖点不能超过 15 个字符')
      const sellPointAvailableTimesSet = raw?.sellPointAvailableTimes !== undefined
      const sellPointAvailableTimes = sellPointAvailableTimesSet ? String(raw.sellPointAvailableTimes || '') : ''
      if (sellPointAvailableTimesSet && sellPointAvailableTimes !== '') {
        let parsed
        try { parsed = JSON.parse(sellPointAvailableTimes) } catch { throw new UserError('卖点展示期必须是合法 JSON 字符串') }
        if (Number(parsed?.code) !== 2 || !Array.isArray(parsed?.value) || parsed.value.length < 2 || !parsed.value[0] || !parsed.value[1]) throw new UserError('卖点展示期需要开始和结束时间')
      }
      const detailImages = (Array.isArray(raw?.detailImages) ? raw.detailImages : []).slice(0, 40).map(item => String(item || '').trim()).filter(Boolean)
      const storeCategories = (Array.isArray(raw?.storeCategories) ? raw.storeCategories : []).slice(0, 30).map(item => String(item || '').trim()).filter(Boolean)
      const optionalServicesSet = raw?.optionalServices !== undefined
      const optionalServices = optionalServicesSet
        ? (Array.isArray(raw.optionalServices) ? raw.optionalServices : []).slice(0, 20).map(item => ({
          name: String(item?.name || '').trim(),
          options: (Array.isArray(item?.options) ? item.options : []).map(value => String(value || '').trim()).filter(Boolean),
        })).filter(item => item.name && item.options.length > 0)
        : []
      if (optionalServicesSet && optionalServices.length !== (Array.isArray(raw.optionalServices) ? raw.optionalServices.length : 0)) throw new UserError('可选服务需要服务名和至少一个选项')
      const skuFields = raw?.skuFields && typeof raw.skuFields === 'object' ? raw.skuFields : null
      const shippingMode = Number(raw?.shippingMode) || 0
      const returnPolicySet = raw?.returnPolicy !== undefined
      const returnPolicy = returnPolicySet ? String(raw.returnPolicy || '') : ''
      const shippingTimeX = raw?.shippingTimeX === undefined ? '' : String(raw.shippingTimeX || '').trim()
      if (shippingTimeX) {
        let parsed
        try { parsed = JSON.parse(shippingTimeX) } catch { throw new UserError('可售时间必须是合法 JSON 字符串') }
        if (Number(parsed?.code) === 1) {
          if (String(parsed?.value) !== '-') throw new UserError('营业全时段可售的 value 必须是 "-"')
        } else if (Number(parsed?.code) === 2) {
          if (!Array.isArray(parsed?.value) || parsed.value.length < 1 || !String(parsed.value[0] || '').trim()) throw new UserError('指定时间可售缺少开始时间')
        } else {
          throw new UserError('可售时间 code 只能是 1 或 2')
        }
      }
      if (shippingMode && shippingMode !== 1 && shippingMode !== 2) throw new UserError('发货模式只能是 1 或 2')
      if (shippingMode === 2) throw new UserError('预售尚未接入：需要预售时间和配送时间，请先完成平台预售配置')
      if (detailImages.some(url => !/^https?:\/\//i.test(url))) throw new UserError('图片详情必须是 http(s) URL')
      if (!title && tags.length === 0 && attributes.length === 0 && !categoryId && imageUrl === '' && detailText === '' && sellingPoint === '' && !sellPointAvailableTimesSet && detailImages.length === 0 && storeCategories.length === 0 && !optionalServicesSet && !skuFields && !shippingMode && !returnPolicySet && !shippingTimeX) continue
      items.push({
        key: storeId + ':' + spuId,
        storeId,
        spuId,
        name: String(raw?.name || ''),
        skuIds: (Array.isArray(raw?.skuIds) ? raw.skuIds : []).map(Number).filter(Boolean),
        title,
        tags,
        attributes,
        categoryId,
        categoryName,
        imageUrl,
        detailText,
        sellingPoint,
        sellPointAvailableTimesSet,
        sellPointAvailableTimes,
        detailImages,
        storeCategories,
        optionalServicesSet,
        optionalServices,
        skuFields,
        shippingMode,
        returnPolicySet,
        returnPolicy,
        shippingTimeX,
        status: 'queued',
        fields: {},
        error: '',
      })
    }
    if (items.length === 0) throw new UserError('没有可下发的字段')
    const jobs = await this.loadContentBatchJobs()
    const job = {
      id: 'pcj-' + now() + '-' + Math.random().toString(36).slice(2, 6),
      status: 'queued',
      itemCount: items.length,
      items,
      createdAt: now(),
      startedAt: 0,
      finishedAt: 0,
      error: '',
      requestedBy: String(input.requestedBy || 'batch-editor'),
    }
    jobs.unshift(job)
    await this.saveContentBatchJobs(jobs)
    setTimeout(() => { this.runContentBatchJob(job.id).catch(() => {}) }, 0)
    return job
  }

  async runContentBatchJob(id) {
    const jobs = await this.loadContentBatchJobs()
    const job = jobs.find(item => item.id === id)
    if (!job || !['queued', 'running'].includes(job.status)) return job
    job.status = 'running'
    job.startedAt = now()
    await this.saveContentBatchJobs(jobs)
    let okCount = 0
    let failedCount = 0
    const save = async () => { await this.saveContentBatchJobs(jobs) }
    for (const item of job.items) {
      item.status = 'running'
      item.error = ''
      await save()
      const errors = []
      let anyOk = false
      try {
        if (item.title) {
          item.fields.title = 'verifying'
          await save()
          try {
            await this.preflightContentAction({ storeId: item.storeId, spuId: item.spuId, kind: 'title', value: item.title })
            const dry = await withTimeout(this.productTitleDryRun({ storeId: item.storeId, spuId: item.spuId, title: item.title, requestedBy: 'content-job' }), 30000, '标题 dry-run')
            const result = await withTimeout(this.approveProductTitleWrite(dry.approval.id, { confirm: true }), 80000, '标题保存')
            item.fields.title = result.verified === true ? 'success' : 'failed'
            if (result.verified === true) anyOk = true; else errors.push('标题未验证（current=' + String(result.approval?.readback?.title || '') + ' expected=' + item.title + '）')
          } catch (error) {
            item.fields.title = 'failed'
            errors.push('标题：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        for (const tag of item.tags) {
          const fieldKey = 'tag:' + tag.name
          item.fields[fieldKey] = 'verifying'
          await save()
          try {
            const tagItems = (item.skuIds.length > 0 ? item.skuIds : [0]).filter(Boolean).map(skuId => ({ storeId: item.storeId, skuId }))
            if (tagItems.length === 0) throw new UserError('缺少 SKU')
            const dry = await this.productTagDryRun({ storeId: item.storeId, tagName: tag.name, mode: tag.mode, items: tagItems, requestedBy: 'content-job' })
            const result = await this.approveProductTagWrite(dry.approval.id, { confirm: true })
            const readback = await this.inspectProductTags(item.storeId, item.spuId)
            const readbackNames = (readback?.tags || []).map(entry => String(entry.name || ''))
            const readbackOk = tag.mode === 'remove' ? !readbackNames.includes(tag.name) : readbackNames.includes(tag.name)
            const tagOk = readbackOk
            item.fields[fieldKey] = tagOk ? 'success' : 'failed'
            if (tagOk) anyOk = true; else errors.push('标签 ' + tag.name + ' 读回未生效（当前：' + (readbackNames.join('、') || '无') + '）')
          } catch (error) {
            item.fields[fieldKey] = 'failed'
            errors.push('标签 ' + tag.name + '：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.attributes.length > 0) {
          item.fields.attributes = 'verifying'
          await save()
          try {
            const dry = await this.productAttributeDryRun({ storeId: item.storeId, spuId: item.spuId, attributes: item.attributes, requestedBy: 'content-job' })
            const result = await this.approveProductAttributeWrite(dry.approval.id, { confirm: true })
            item.fields.attributes = result.verified === true ? 'success' : 'failed'
            if (result.verified === true) anyOk = true; else errors.push('属性未验证')
          } catch (error) {
            item.fields.attributes = 'failed'
            errors.push('属性：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.categoryId) {
          item.fields.category = 'verifying'
          await save()
          try {
            const dry = await this.productCategoryDryRun({ storeId: item.storeId, spuId: item.spuId, categoryId: item.categoryId, categoryName: item.categoryName, requestedBy: 'content-job' })
            const result = await this.approveProductCategoryWrite(dry.approval.id, { confirm: true })
            item.fields.category = result.verified === true ? 'success' : 'failed'
            if (result.verified === true) anyOk = true; else errors.push('类目未验证')
          } catch (error) {
            item.fields.category = 'failed'
            errors.push('类目：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.imageUrl) {
          item.fields.image = 'verifying'
          await save()
          try {
            await this.preflightContentAction({ storeId: item.storeId, spuId: item.spuId, kind: 'image', value: item.imageUrl })
            const dry = await this.productImageDryRun({ storeId: item.storeId, spuId: item.spuId, imageUrl: item.imageUrl, requestedBy: 'content-job' })
            const result = await this.approveProductImageWrite(dry.approval.id, { confirm: true })
            item.fields.image = result.verified === true ? 'success' : 'failed'
            if (result.verified === true) anyOk = true; else errors.push('主图未验证（current=' + String(result.approval?.readback?.imageUrl || '') + ' expected=' + item.imageUrl + '）')
          } catch (error) {
            item.fields.image = 'failed'
            errors.push('主图：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.detailText !== '') {
          item.fields.detail = 'verifying'
          await save()
          try {
            const dry = await this.productDetailDryRun({ storeId: item.storeId, spuId: item.spuId, text: item.detailText, requestedBy: 'content-job' })
            const result = await this.approveProductDetailWrite(dry.approval.id, { confirm: true })
            item.fields.detail = result.verified === true ? 'success' : 'failed'
            if (result.verified === true) anyOk = true; else errors.push('详情未验证')
          } catch (error) {
            item.fields.detail = 'failed'
            errors.push('详情：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.sellingPoint !== '') {
          item.fields.sellingPoint = 'verifying'
          await save()
          try {
            const template = await this.freshProductSavePayload(item.storeId, item.spuId)
            template.uniProductVo.sellingPoint = item.sellingPoint
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const current = String(detail?.data?.uniProductVo?.sellingPoint || '')
            const ok = saveResult?.stage === 'saved' && current === item.sellingPoint
            item.fields.sellingPoint = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('商品卖点未验证')
          } catch (error) {
            item.fields.sellingPoint = 'failed'
            errors.push('商品卖点：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.sellPointAvailableTimesSet) {
          item.fields.sellingPointPeriod = 'verifying'
          await save()
          try {
            const template = await this.getProductSavePayload(item.storeId, item.spuId)
            template.uniProductVo.sellPointAvailableTimes = item.sellPointAvailableTimes
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const current = String(detail?.data?.uniProductVo?.sellPointAvailableTimes || '')
            const normalizePeriod = value => {
              const text = String(value || '').trim()
              if (text === '') return ''
              try { return JSON.stringify(JSON.parse(text)) } catch { return text }
            }
            const ok = saveResult?.stage === 'saved' && normalizePeriod(current) === normalizePeriod(item.sellPointAvailableTimes)
            item.fields.sellingPointPeriod = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('卖点展示期未验证：' + (saveResult?.save?.message || saveResult?.stage || '无返回') + ' (current=' + current + ')')
          } catch (error) {
            item.fields.sellingPointPeriod = 'failed'
            errors.push('卖点展示期：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.detailImages.length > 0) {
          item.fields.detailImages = 'verifying'
          await save()
          try {
            const template = await this.freshProductSavePayload(item.storeId, item.spuId)
            template.uniProductVo.productPicDesc = item.detailImages.slice()
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const current = (Array.isArray(detail?.data?.uniProductVo?.productPicDesc) ? detail.data.uniProductVo.productPicDesc : []).map(String)
            const ok = saveResult?.stage === 'saved' && JSON.stringify(current) === JSON.stringify(item.detailImages)
            item.fields.detailImages = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('图片详情未验证')
          } catch (error) {
            item.fields.detailImages = 'failed'
            errors.push('图片详情：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.storeCategories.length > 0) {
          item.fields.storeCategories = 'verifying'
          await save()
          try {
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const currentTags = Array.isArray(detail?.data?.uniProductVo?.tagList) ? detail.data.uniProductVo.tagList : []
            const currentByName = new Map(currentTags.map(entry => [String(entry?.tag?.name || ''), entry]))
            const desired = []
            for (const name of item.storeCategories) {
              if (currentByName.has(name)) desired.push(currentByName.get(name))
              else desired.push(await this.buildStoreTagEntry(item.storeId, name))
            }
            const template = await this.freshProductSavePayload(item.storeId, item.spuId)
            template.uniProductVo.tagList = desired
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const readback = await this.readProductDetail(item.storeId, item.spuId)
            const readbackNames = (readback?.data?.uniProductVo?.tagList || []).map(entry => String(entry?.tag?.name || ''))
            const readbackOk = item.storeCategories.every(name => readbackNames.includes(name))
            item.fields.storeCategories = readbackOk ? 'success' : 'failed'
            if (readbackOk) anyOk = true; else errors.push('店内分类未验证（当前：' + (readbackNames.join('、') || '无') + '）')
          } catch (error) {
            item.fields.storeCategories = 'failed'
            errors.push('店内分类：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.optionalServicesSet) {
          item.fields.optionalServices = 'verifying'
          await save()
          try {
            const template = await this.getProductSavePayload(item.storeId, item.spuId)
            template.uniProductVo.customAttr = item.optionalServices.map((service, index) => ({
              code: '0',
              name: service.name,
              productPropMeta: { required: 0, inputType: 0, textMaxLength: 0, sequence: index + 1, optionMaxSize: 0, characterType: null },
              productPropValues: service.options.map((value, optionIndex) => ({
                id: 0,
                value,
                picUrl: '',
                sequence: optionIndex + 1,
                isDefault: 0,
                remark: '',
                valueExtend: '',
                description: '',
                sell_status: 0,
              })),
            }))
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const current = (detail?.data?.uniProductVo?.customAttr || []).map(service => ({
              name: String(service.name || ''),
              options: (service.productPropValues || []).map(value => String(value.value || '')).filter(Boolean),
            }))
            const normalizeServices = list => JSON.stringify((list || []).map(service => ({ name: service.name, options: service.options })))
            const ok = saveResult?.stage === 'saved' && normalizeServices(current) === normalizeServices(item.optionalServices)
            item.fields.optionalServices = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('可选服务未验证：' + (saveResult?.save?.message || saveResult?.stage || '无返回') + ' (current=' + normalizeServices(current) + ')')
          } catch (error) {
            item.fields.optionalServices = 'failed'
            errors.push('可选服务：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.skuFields && Object.keys(item.skuFields).length > 0) {
          item.fields.skuFields = 'verifying'
          await save()
          try {
            const template = await this.freshProductSavePayload(item.storeId, item.spuId)
            const skus = Array.isArray(template.uniProductVo.skus) ? template.uniProductVo.skus : []
            const changed = []
            for (const [skuIdText, fields] of Object.entries(item.skuFields)) {
              const skuId = Number(skuIdText)
              const entry = skus.find(item => Number(item?.productSku?.productSkuId?.id || 0) === skuId)
              if (!entry) throw new UserError('保存模板中找不到 SKU：' + skuId)
              const sku = entry.productSku
              if (fields.barcode !== undefined) {
                sku.productSkuUpc = { ...(sku.productSkuUpc || {}), upc: String(fields.barcode) }
              }
              if (fields.weight !== undefined) {
                sku.productSkuWeight = { ...(sku.productSkuWeight || {}), weight: Number(fields.weight), weightUnit: String(fields.weightUnit || sku.productSkuWeight?.weightUnit || '克(g)') }
              }
              if (fields.minPurchase !== undefined) sku.minOrderCount = Number(fields.minPurchase)
              if (fields.storeCode !== undefined) sku.productSkuId = { ...(sku.productSkuId || {}), sourceFoodCode: String(fields.storeCode) }
              changed.push(skuId)
            }
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const readback = await this.readProductDetail(item.storeId, item.spuId)
            const readbackSkus = Array.isArray(readback?.data?.uniProductVo?.skus) ? readback.data.uniProductVo.skus : []
            const readbackById = new Map(readbackSkus.map(entry => [Number(entry?.productSku?.productSkuId?.id || 0), entry.productSku]))
            const ok = changed.every(skuId => {
              const expected = item.skuFields[String(skuId)] || {}
              const actual = readbackById.get(skuId) || {}
              if (expected.barcode !== undefined && String(actual.productSkuUpc?.upc || '') !== String(expected.barcode)) return false
              if (expected.weight !== undefined && Number(actual.productSkuWeight?.weight || 0) !== Number(expected.weight)) return false
              if (expected.minPurchase !== undefined && Number(actual.minOrderCount || 0) !== Number(expected.minPurchase)) return false
              if (expected.storeCode !== undefined && String(actual.productSkuId?.sourceFoodCode || '') !== String(expected.storeCode)) return false
              return true
            })
            item.fields.skuFields = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('SKU 字段未验证')
          } catch (error) {
            item.fields.skuFields = 'failed'
            errors.push('SKU 字段：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.shippingMode) {
          item.fields.shippingMode = 'verifying'
          await save()
          try {
            const template = await this.getProductSavePayload(item.storeId, item.spuId)
            template.uniProductVo.saleType = item.shippingMode
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const current = Number(detail?.data?.uniProductVo?.saleType || 0)
            const ok = saveResult?.stage === 'saved' && current === item.shippingMode
            item.fields.shippingMode = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('发货模式未验证：' + (saveResult?.save?.message || saveResult?.stage || '无返回'))
          } catch (error) {
            item.fields.shippingMode = 'failed'
            errors.push('发货模式：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.shippingTimeX) {
          item.fields.shippingTimeX = 'verifying'
          await save()
          try {
            const template = await this.getProductSavePayload(item.storeId, item.spuId)
            template.uniProductVo.shippingTimeX = item.shippingTimeX
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const currentRaw = String(detail?.data?.uniProductVo?.shippingTimeX || '')
            const normalizeTime = cert => {
              try { return JSON.stringify(JSON.parse(String(cert || ''))) } catch { return String(cert || '') }
            }
            const ok = saveResult?.stage === 'saved' && normalizeTime(currentRaw) === normalizeTime(item.shippingTimeX)
            item.fields.shippingTimeX = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('可售时间未验证：' + (saveResult?.save?.message || saveResult?.stage || '无返回') + ' (current=' + currentRaw + ')')
          } catch (error) {
            item.fields.shippingTimeX = 'failed'
            errors.push('可售时间：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        if (item.returnPolicySet) {
          item.fields.returnPolicy = 'verifying'
          await save()
          try {
            const template = await this.getProductSavePayload(item.storeId, item.spuId)
            const currentDetail = await this.readProductDetail(item.storeId, item.spuId)
            if (!Array.isArray(template.uniProductVo?.bindAttr)) {
              template.uniProductVo.bindAttr = currentDetail?.data?.uniProductVo?.bindAttr
            }
            const bindAttr = (template.uniProductVo.bindAttr || []).find(attr => String(attr.code) === '1200189689' || String(attr.name) === '无理由退货')
            if (!bindAttr) throw new UserError('保存模板缺少无理由退货 bindAttr')
            const target = item.returnPolicy || '不支持7天无理由退货'
            const valueList = currentDetail?.data?.uniProductVo?.productTpl?.bindAttrTpl?.['1200189689']?.valueList || []
            const value = valueList.find(entry => String(entry.value) === target)
            if (!value) throw new UserError('无理由退货不支持该值：' + target)
            bindAttr.productPropValues = [{
              id: Number(value.valueId) || 0,
              value: target,
              picUrl: null,
              sequence: 1,
              isDefault: 0,
              remark: null,
              valueExtend: null,
              description: null,
              sell_status: 0,
            }]
            const saveResult = await this.saveProductPayload(item.storeId, template)
            const detail = await this.readProductDetail(item.storeId, item.spuId)
            const readbackAttr = (detail?.data?.uniProductVo?.bindAttr || []).find(attr => String(attr.code) === '1200189689' || String(attr.name) === '无理由退货')
            const current = String(readbackAttr?.productPropValues?.[0]?.value || '')
            const ok = saveResult?.stage === 'saved' && current === target
            item.fields.returnPolicy = ok ? 'success' : 'failed'
            if (ok) anyOk = true; else errors.push('售后保障未验证：' + (saveResult?.save?.message || saveResult?.stage || '无返回') + ' (current=' + current + ')')
          } catch (error) {
            item.fields.returnPolicy = 'failed'
            errors.push('售后保障：' + (error instanceof Error ? error.message : String(error)))
          }
          await save()
        }
        item.status = errors.length === 0 ? 'success' : (anyOk ? 'partial' : 'failed')
        item.error = errors.join('；')
      } catch (error) {
        item.status = 'failed'
        item.error = error instanceof Error ? error.message : String(error)
      }
      if (item.status === 'success') okCount += 1
      else if (item.status === 'failed') failedCount += 1
      await save()
    }
    job.status = failedCount === job.items.length ? 'failed' : (failedCount > 0 || okCount < job.items.length ? 'partial' : 'succeeded')
    job.finishedAt = now()
    await save()
    return job
  }

  async contentBatchJobStatus(id) {
    const jobs = await this.loadContentBatchJobs()
    return jobs.find(item => item.id === id) || null
  }

  async createProductApproval(action, value, items, options = {}) {
    const list = Array.isArray(items) ? items.slice(0, 200) : []
    if (list.length === 0) throw new UserError('请选择商品')
    if (!['price', 'stock', 'shelf', 'tag'].includes(action)) throw new UserError('不支持的批量操作')
    const mode = options.mode === 'replace' ? 'replace' : options.mode === 'remove' ? 'remove' : 'add'
    const approvals = await this.loadProductApprovals()
    const approval = {
      id: `pa-${now()}-${Math.random().toString(36).slice(2, 8)}`,
      at: now(),
      status: 'pending',
      action,
      value,
      mode: action === 'tag' ? mode : undefined,
      items: list,
      requestedBy: 'panel',
    }
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return approval
  }

  async productSkuState(storeId, skuId) {
    const live = this.productStore.getSkuState(storeId, skuId)
    if (live) return live
    const payload = await this.loadProductSnapshot(storeId)
    if (!payload) return null
    return this.flattenProductSnapshot(payload).find(row => Number(row.skuId) === Number(skuId)) || null
  }

  async refreshSkuSnapshotFromLive(storeId, skuId, spuId) {
    const detail = await this.readProductDetail(storeId, Number(spuId) || 0).catch(() => null)
    const vo = detail?.data?.uniProductVo || {}
    const entry = (vo.skus || []).find(item => Number(item?.productSku?.productSkuId?.id || 0) === Number(skuId))
    if (!entry) return false
    const sku = entry.productSku || {}
    this.productStore.updateSkuState(storeId, skuId, {
      price: Number(sku.productSkuPrice?.price || 0),
      stock: Number(sku.productSkuStock?.stock || 0),
      sellStatus: Number(sku.sellStatus || 0),
    })
    return true
  }

  async productWriteDryRun(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const skuId = Number(input.skuId) || 0
    const action = ['price', 'stock', 'shelf'].includes(input.action) ? input.action : ''
    const value = Number(input.value)
    if (!storeId || !skuId) throw new UserError('storeId 和 skuId 必填')
    this.assertTestStore(storeId)
    if (!action) throw new UserError('action 必须是 price / stock / shelf')
    if (!Number.isFinite(value)) throw new UserError('value 必须是数字')
    if (action === 'price' && value <= 0) throw new UserError('价格必须大于 0')
    if (action === 'stock' && (value < 0 || value > 99999)) throw new UserError('库存必须在 0–99999')
    if (action === 'shelf' && value !== 0 && value !== 1) throw new UserError('上下架值必须是 0 或 1')
    const before = await this.productSkuState(storeId, skuId)
    if (!before) throw new UserError('快照中没有该 SKU，请先执行 Phase 0')
    const approval = {
      id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8),
      kind: 'single-sku',
      status: 'pending',
      storeId,
      storeName: before.storeName,
      skuId,
      spuId: before.spuId,
      action,
      value,
      before: { price: before.price, stock: before.stock, sellStatus: before.sellStatus },
      after: { price: action === 'price' ? value : before.price, stock: action === 'stock' ? value : before.stock, sellStatus: action === 'shelf' ? value : before.sellStatus },
      createdAt: now(),
      expiresAt: now() + 10 * 60 * 1000,
      requestedBy: String(input.requestedBy || 'agent'),
      result: null,
    }
    const approvals = await this.loadProductApprovals()
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval, before, after: approval.after }
  }

  async approveProductWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '写操作必须显式 confirm=true')
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (approval.status !== 'pending') throw new UserError('审批请求已处理：' + approval.status)
    if (approval.expiresAt && approval.expiresAt < now()) {
      approval.status = 'expired'
      await this.saveProductApprovals(approvals)
      throw new UserError('审批已过期，请重新 dry-run')
    }
    await this.assertCapability(approval.action, { mode: 'write', storeIds: [approval.storeId] })
    this.assertTestStore(approval.storeId)
    const session = this.sessionFor(approval.storeId)
    if (session.state !== 'running') throw new UserError('门店未运行，不能写入')
    let writeResult = null
    let readback = null
    let verified = false
    try {
      writeResult = await this.batchProductWrite(approval.action, approval.value, [{ storeId: approval.storeId, skuId: approval.skuId, spuId: approval.spuId }], {})
      await this.syncStoreProducts(approval.storeId)
      await this.refreshSkuSnapshotFromLive(approval.storeId, approval.skuId, approval.spuId)
      readback = await this.productSkuState(approval.storeId, approval.skuId)
      const target = approval.action === 'price' ? Number(readback?.price) : approval.action === 'stock' ? Number(readback?.stock) : Number(readback?.sellStatus)
      verified = target === Number(approval.value)
      if (!verified) {
        const beforeValue = approval.action === 'price' ? approval.before.price : approval.action === 'stock' ? approval.before.stock : approval.before.sellStatus
        try {
          await this.batchProductWrite(approval.action, beforeValue, [{ storeId: approval.storeId, skuId: approval.skuId, spuId: approval.spuId }], { allowDuringKill: true })
          await this.syncStoreProducts(approval.storeId)
          await this.refreshSkuSnapshotFromLive(approval.storeId, approval.skuId, approval.spuId)
          const rollback = await this.productSkuState(approval.storeId, approval.skuId)
          const rollbackValue = approval.action === 'price' ? rollback?.price : approval.action === 'stock' ? rollback?.stock : rollback?.sellStatus
          approval.rollbackReadback = rollback ? { price: rollback.price, stock: rollback.stock, sellStatus: rollback.sellStatus } : null
          approval.status = Number(rollbackValue) === Number(beforeValue) ? 'rolled_back' : 'rollback_failed'
        } catch (rollbackError) {
          approval.status = 'rollback_failed'
          approval.error = '读回不一致，自动恢复失败：' + (rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
        }
      } else {
        approval.status = 'approved'
      }
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof Error ? error.message : String(error)
    }
    approval.approvedAt = now()
    approval.writeResult = writeResult
    approval.readback = readback ? { price: readback.price, stock: readback.stock, sellStatus: readback.sellStatus } : null
    approval.verified = verified
    await this.saveProductApprovals(approvals)
    return { approval, writeResult, readback, verified }
  }

  async rejectProductWrite(id) {
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (approval.status !== 'pending') throw new UserError('审批请求已处理')
    approval.status = 'rejected'
    approval.rejectedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval }
  }

  async restoreProductWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '恢复必须显式 confirm=true')
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (!['approved', 'verification_failed', 'failed'].includes(approval.status)) throw new UserError('当前状态不能恢复')
    this.assertTestStore(approval.storeId)
    const before = approval.action === 'price' ? approval.before.price : approval.action === 'stock' ? approval.before.stock : approval.before.sellStatus
    const session = this.sessionFor(approval.storeId)
    if (session.state !== 'running') throw new UserError('门店未运行，不能恢复')
    const restoreResult = await this.batchProductWrite(approval.action, before, [{ storeId: approval.storeId, skuId: approval.skuId, spuId: approval.spuId }], {})
    await this.syncStoreProducts(approval.storeId)
    const readback = await this.productSkuState(approval.storeId, approval.skuId)
    const current = approval.action === 'price' ? readback?.price : approval.action === 'stock' ? readback?.stock : readback?.sellStatus
    approval.status = Number(current) === Number(before) ? 'restored' : 'restore_failed'
    approval.restoredAt = now()
    approval.restoreResult = restoreResult
    approval.restoreReadback = readback ? { price: readback.price, stock: readback.stock, sellStatus: readback.sellStatus } : null
    await this.saveProductApprovals(approvals)
    return { approval, readback, verified: Number(current) === Number(before) }
  }

  async productBatchWriteDryRun(input = {}) {
    const action = ['price', 'stock', 'shelf'].includes(input.action) ? input.action : ''
    const value = Number(input.value)
    if (!action) throw new UserError('action 必须是 price / stock / shelf')
    if (!Number.isFinite(value)) throw new UserError('value 必须是数字')
    if (action === 'price' && value <= 0) throw new UserError('价格必须大于 0')
    if (action === 'stock' && (value < 0 || value > 99999)) throw new UserError('库存必须在 0–99999')
    if (action === 'shelf' && value !== 0 && value !== 1) throw new UserError('上下架值必须是 0 或 1')
    const rawItems = Array.isArray(input.items) ? input.items : []
    if (rawItems.length === 0) throw new UserError('至少选择一个 SKU')
    if (rawItems.length > 50) throw new UserError('单次最多 50 个 SKU')
    const countStores = new Set(rawItems.map(item => String(item.storeId || ''))).size
    if (input.allowMultiStore !== true && countStores > 1) throw new UserError('单店批量写入不能跨门店；跨店请显式 allowMultiStore=true')
    for (const storeId of new Set(rawItems.map(item => String(item.storeId || '')))) this.assertTestStore(storeId)
    const items = []
    for (const raw of rawItems) {
      const storeId = String(raw?.storeId || '').trim()
      const skuId = Number(raw?.skuId) || 0
      const store = this.findStore(storeId)
      if (!store || !skuId) { items.push({ storeId, skuId, status: 'blocked', blocker: !store ? '门店不存在' : '缺少 SKU' }); continue }
      const before = await this.productSkuState(storeId, skuId)
      if (!before) { items.push({ storeId, storeName: store.name, skuId, status: 'blocked', blocker: '快照中没有该 SKU' }); continue }
      const item = {
        storeId, storeName: store.name, skuId, spuId: before.spuId, name: before.name,
        before: { price: before.price, stock: before.stock, sellStatus: before.sellStatus },
        after: { price: action === 'price' ? value : before.price, stock: action === 'stock' ? value : before.stock, sellStatus: action === 'shelf' ? value : before.sellStatus },
        status: 'pending', blocker: '',
      }
      items.push(item)
    }
    const approval = {
      id: 'pa-' + now() + '-' + Math.random().toString(36).slice(2, 8),
      kind: 'batch-sku', status: 'pending', action, value,
      stores: [...new Set(items.map(item => item.storeId))],
      items, createdAt: now(), expiresAt: now() + 10 * 60 * 1000,
      requestedBy: String(input.requestedBy || 'agent'), matrix: null,
    }
    const approvals = await this.loadProductApprovals()
    approvals.unshift(approval)
    await this.saveProductApprovals(approvals)
    return { dryRun: true, requiresConfirmation: true, approval, totals: { items: items.length, blocked: items.filter(item => item.status === 'blocked').length, stores: approval.stores.length } }
  }

  async approveProductBatchWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '批量写入必须显式 confirm=true')
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (approval.kind !== 'batch-sku') throw new UserError('不是批量写入审批')
    for (const storeId of new Set((approval.items || []).map(item => item.storeId))) this.assertTestStore(storeId)
    await this.assertCapability(approval.action, { mode: 'write', storeIds: (approval.items || []).map(item => item.storeId) })
    if (approval.status !== 'pending') throw new UserError('审批请求已处理：' + approval.status)
    if (approval.expiresAt && approval.expiresAt < now()) { approval.status = 'expired'; await this.saveProductApprovals(approvals); throw new UserError('审批已过期') }
    const matrix = []
    const prepared = new Set()
    for (const item of approval.items) {
      if (item.status === 'blocked') { matrix.push({ ...item, status: 'skipped' }); continue }
      const session = this.sessionFor(item.storeId)
      if (session.state !== 'running') { matrix.push({ ...item, status: 'failed', error: '门店未运行' }); continue }
      if (!prepared.has(item.storeId)) {
        await session.navigate('https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list')
        await new Promise(resolve => setTimeout(resolve, 1500))
        prepared.add(item.storeId)
      }
      const current = await this.productSkuState(item.storeId, item.skuId)
      const before = current ? { price: current.price, stock: current.stock, sellStatus: current.sellStatus } : item.before
      let writeResult = null
      let readback = null
      let rollbackReadback = null
      let status = 'failed'
      let error = ''
      try {
        writeResult = await this.batchProductWrite(approval.action, approval.value, [{ storeId: item.storeId, skuId: item.skuId, spuId: item.spuId }], {})
        await this.syncStoreProducts(item.storeId)
        await this.refreshSkuSnapshotFromLive(item.storeId, item.skuId, item.spuId)
        readback = await this.productSkuState(item.storeId, item.skuId)
        const actual = approval.action === 'price' ? readback?.price : approval.action === 'stock' ? readback?.stock : readback?.sellStatus
        if (Number(actual) === Number(approval.value)) status = 'verified'
        else {
          const restoreValue = approval.action === 'price' ? before.price : approval.action === 'stock' ? before.stock : before.sellStatus
          try {
            await this.batchProductWrite(approval.action, restoreValue, [{ storeId: item.storeId, skuId: item.skuId, spuId: item.spuId }], { allowDuringKill: true })
            await this.syncStoreProducts(item.storeId)
            await this.refreshSkuSnapshotFromLive(item.storeId, item.skuId, item.spuId)
            const rollback = await this.productSkuState(item.storeId, item.skuId)
            const rollbackValue = approval.action === 'price' ? rollback?.price : approval.action === 'stock' ? rollback?.stock : rollback?.sellStatus
            status = Number(rollbackValue) === Number(restoreValue) ? 'rolled_back' : 'rollback_failed'
            rollbackReadback = rollback ? { price: rollback.price, stock: rollback.stock, sellStatus: rollback.sellStatus } : null
            error = '写入后读回不一致，已尝试恢复原值'
          } catch (rollbackError) {
            status = 'rollback_failed'
            error = '写入后读回不一致，恢复失败：' + (rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
          }
        }
      } catch (writeError) {
        error = writeError instanceof Error ? writeError.message : String(writeError)
      }
      matrix.push({ ...item, before, status, error, writeResult, readback: readback ? { price: readback.price, stock: readback.stock, sellStatus: readback.sellStatus } : null, rollbackReadback })
    }
    approval.matrix = matrix
    approval.approvedAt = now()
    const statuses = matrix.map(item => item.status)
    if (statuses.every(status => ['verified', 'skipped'].includes(status))) approval.status = 'approved'
    else if (statuses.every(status => ['verified', 'skipped', 'rolled_back'].includes(status))) approval.status = 'rolled_back'
    else if (statuses.includes('verified')) approval.status = 'partial'
    else approval.status = 'failed'
    await this.saveProductApprovals(approvals)
    return { approval, matrix, totals: { total: matrix.length, verified: matrix.filter(i => i.status === 'verified').length, skipped: matrix.filter(i => i.status === 'skipped').length, failed: matrix.filter(i => ['failed', 'rolled_back', 'rollback_failed'].includes(i.status)).length } }
  }

  async restoreProductBatchWrite(id, input = {}) {
    await this.assertConfirmForApproval(id, input, '批量恢复必须显式 confirm=true')
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (!Array.isArray(approval.matrix)) throw new UserError('该审批没有执行矩阵')
    for (const storeId of new Set(approval.matrix.map(item => item.storeId))) this.assertTestStore(storeId)
    const matrix = []
    const prepared = new Set()
    for (const item of approval.matrix) {
      if (!['verified', 'rolled_back', 'rollback_failed'].includes(item.status)) { matrix.push({ ...item, restoreStatus: 'skipped' }); continue }
      const session = this.sessionFor(item.storeId)
      if (session.state !== 'running') { matrix.push({ ...item, restoreStatus: 'failed', restoreError: '门店未运行' }); continue }
      if (!prepared.has(item.storeId)) {
        await session.navigate('https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list')
        await new Promise(resolve => setTimeout(resolve, 1500))
        prepared.add(item.storeId)
      }
      const before = item.before
      const value = approval.action === 'price' ? before.price : approval.action === 'stock' ? before.stock : before.sellStatus
      try {
        await this.batchProductWrite(approval.action, value, [{ storeId: item.storeId, skuId: item.skuId, spuId: item.spuId }], { allowDuringKill: true })
        await this.syncStoreProducts(item.storeId)
        const readback = await this.productSkuState(item.storeId, item.skuId)
        const actual = approval.action === 'price' ? readback?.price : approval.action === 'stock' ? readback?.stock : readback?.sellStatus
        matrix.push({ ...item, restoreStatus: Number(actual) === Number(value) ? 'restored' : 'restore_failed', restoreReadback: readback ? { price: readback.price, stock: readback.stock, sellStatus: readback.sellStatus } : null })
      } catch (error) {
        matrix.push({ ...item, restoreStatus: 'restore_failed', restoreError: error instanceof Error ? error.message : String(error) })
      }
    }
    approval.restoreMatrix = matrix
    approval.restoredAt = now()
    approval.status = matrix.every(item => ['restored', 'skipped'].includes(item.restoreStatus)) ? 'restored' : 'restore_partial'
    await this.saveProductApprovals(approvals)
    return { approval, matrix, totals: { total: matrix.length, restored: matrix.filter(i => i.restoreStatus === 'restored').length, failed: matrix.filter(i => i.restoreStatus === 'restore_failed').length } }
  }

  async approveProductApproval(id) {
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (approval.status !== 'pending') throw new UserError('审批请求已处理')
    const storeIds = new Set((Array.isArray(approval.items) ? approval.items : []).map(item => String(item?.storeId || '')).filter(Boolean))
    if (storeIds.size === 0 && approval.storeId) storeIds.add(String(approval.storeId))
    for (const storeId of storeIds) this.assertTestStore(storeId)
    const result = await this.batchProductWrite(approval.action, approval.value, approval.items, { mode: approval.mode })
    approval.status = 'approved'
    approval.approvedAt = now()
    approval.result = result
    await this.saveProductApprovals(approvals)
    return { approval, result }
  }

  async rejectProductApproval(id) {
    const approvals = await this.loadProductApprovals()
    const approval = approvals.find(item => item.id === id)
    if (!approval) throw new UserError('审批请求不存在')
    if (approval.status !== 'pending') throw new UserError('审批请求已处理')
    approval.status = 'rejected'
    approval.rejectedAt = now()
    await this.saveProductApprovals(approvals)
    return { approval }
  }

  async probeProductUi(storeId) {
    const session = await this.ensureProductPage(storeId)
    await new Promise(resolve => setTimeout(resolve, 3000))
    const clickScript = `(() => {
      const nodes = Array.from(document.querySelectorAll('*')).filter(el => el.children.length === 0);
      const target = nodes.find(el => String(el.textContent || '').trim() === '商品列表') || nodes.find(el => String(el.textContent || '').trim() === '商品管理');
      if (!target) return { clicked: false };
      target.click();
      return { clicked: true, text: String(target.textContent || '').trim() };
    })()`
    const clicked = await session.cdp.send('Runtime.evaluate', { expression: clickScript, returnByValue: true, timeout: 30000 })
    await new Promise(resolve => setTimeout(resolve, 5000))
    const expression = `(() => {
      const nodes = Array.from(document.querySelectorAll('a,button,[role="button"]')).slice(0, 300).map(el => ({ tag: el.tagName, text: String(el.innerText || el.textContent || '').trim().slice(0, 80), href: el.href || '', id: el.id || '', cls: String(el.className || '').slice(0, 120) })).filter(item => item.text || item.href);
      const iframes = Array.from(document.querySelectorAll('iframe')).map((frame, index) => {
        let doc = null; let error = '';
        try { doc = frame.contentDocument } catch (e) { error = String(e.message || e) }
        const frameNodes = doc ? Array.from(doc.querySelectorAll('a,button,[role="button"]')).slice(0, 300).map(el => ({ tag: el.tagName, text: String(el.innerText || el.textContent || '').trim().slice(0, 80), href: el.href || '', id: el.id || '', cls: String(el.className || '').slice(0, 120) })).filter(item => item.text || item.href) : [];
        const fileInputs = doc ? Array.from(doc.querySelectorAll('input[type=file]')).map(el => ({ accept: el.accept || '', multiple: el.multiple === true, hidden: el.offsetParent === null, name: el.name || '', id: el.id || '' })) : [];
        const uploadNodes = frameNodes.filter(item => /上传|替换|主图|图片/.test(item.text));
        return { index, src: frame.src, error, text: doc ? String(doc.body?.innerText || '').slice(0, 4000) : '', nodes: frameNodes, fileInputs, uploadNodes };
      });
      return { url: location.href, title: document.title, text: String(document.body?.innerText || '').slice(0, 3000), nodes, iframes };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
    const value = result && result.result ? result.result.value : null
    return { ...(value || {}), clicked: clicked?.result?.value || null }
  }

  async storeTargets(storeId) {
    const store = this.findStore(storeId)
    const session = this.sessionFor(storeId)
    const port = session?.debugPort || store.debugPort
    if (!port) return []
    const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`)
    return (Array.isArray(targets) ? targets : []).filter(item => item.type === 'page').map(item => ({ id: item.id, title: item.title, url: item.url, type: item.type }))
  }

  async probeProductEdit(storeId, productName) {
    const session = await this.ensureProductPage(storeId)
    await new Promise(resolve => setTimeout(resolve, 3000))
    const menuScript = `(() => {
      const nodes = Array.from(document.querySelectorAll('*')).filter(el => el.children.length === 0);
      const target = nodes.find(el => String(el.textContent || '').trim() === '商品列表') || nodes.find(el => String(el.textContent || '').trim() === '商品管理');
      if (target) target.click();
      return { clicked: Boolean(target) };
    })()`
    await session.cdp.send('Runtime.evaluate', { expression: menuScript, returnByValue: true, timeout: 30000 })
    await new Promise(resolve => setTimeout(resolve, 5000))
    const script = `(() => {
      const name = ${JSON.stringify(String(productName || ''))};
      const frames = Array.from(document.querySelectorAll('iframe'));
      for (const frame of frames) {
        let doc = null;
        try { doc = frame.contentDocument } catch {}
        if (!doc) continue;
        const leaves = Array.from(doc.querySelectorAll('*')).filter(el => el.children.length === 0 && String(el.textContent || '').includes(name));
        for (const leaf of leaves) {
          let row = leaf;
          for (let i = 0; i < 10 && row; i += 1) {
            const edit = Array.from(row.querySelectorAll('button')).find(btn => String(btn.textContent || '').trim() === '编辑');
            if (edit) {
              try { frame.scrollIntoView({ block: 'center' }) } catch {}
              edit.scrollIntoView({ block: 'center' });
              const fr = frame.getBoundingClientRect();
              const r = edit.getBoundingClientRect();
              return { clicked: true, name, frameSrc: frame.src, x: fr.left + r.left + r.width / 2, y: fr.top + r.top + r.height / 2, viewport: { w: window.innerWidth, h: window.innerHeight } };
            }
            row = row.parentElement;
          }
        }
        const edit = Array.from(doc.querySelectorAll('button')).find(btn => String(btn.textContent || '').trim() === '编辑');
        if (edit) {
          try { frame.scrollIntoView({ block: 'center' }) } catch {}
          edit.scrollIntoView({ block: 'center' });
          const fr = frame.getBoundingClientRect();
          const r = edit.getBoundingClientRect();
          return { clicked: true, name: 'first-edit', frameSrc: frame.src, x: fr.left + r.left + r.width / 2, y: fr.top + r.top + r.height / 2, viewport: { w: window.innerWidth, h: window.innerHeight } };
        }
      }
      return { clicked: false, name };
    })()`
    const clicked = await session.cdp.send('Runtime.evaluate', { expression: script, returnByValue: true, timeout: 30000 })
    const hit = clicked?.result?.value || null
    if (hit?.clicked && Number.isFinite(hit.x) && Number.isFinite(hit.y)) {
      await session.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hit.x, y: hit.y })
      await session.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'left', clickCount: 1 })
      await session.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'left', clickCount: 1 })
    }
    await new Promise(resolve => setTimeout(resolve, 6000))
    const probe = await this.probeProductUi(storeId)
    const targets = await this.storeTargets(storeId).catch(() => [])
    return { clicked: clicked?.result?.value || null, targets, probe }
  }

  async prevalidateProductPayload(storeId, payload) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const json = JSON.stringify(payload)
    const expression = `(async () => {
      if (!window.H5guard || !window.H5guard.sign) return { stage: 'sign-missing' };
      const jsonStr = ${JSON.stringify(json)};
      const preSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniPreValidate', data: jsonStr });
      const preRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniPreValidate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, preSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const pre = await preRes.json().catch(() => null);
      return { status: preRes.status, pre };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 30000 })
    return result && result.result ? result.result.value : null
  }

  async probeProductSavePayload(storeId, spuId) {
    await this.ensureProductPage(storeId)
    const detail = await this.readProductDetail(storeId, spuId)
    const original = detail?.data?.uniProductVo
    if (!original) throw new UserError('商品详情缺少 uniProductVo')
    const base = JSON.parse(JSON.stringify(original))
    const rawTags = Array.isArray(original.tagList) ? original.tagList : []
    const tagIds = rawTags.map(item => Number(item?.tag?.tagId?.id || item?.tagId?.id || item?.id || 0)).filter(Boolean)
    delete base.tagList
    const category = base.category || {}
    const categoryId = category.categoryId || base.categoryId || 0
    const variants = [
      { name: 'current', vo: { ...base, category, categoryId, categoryIdPath: category.categoryIdPath, categoryName: category.categoryName } },
      { name: 'top-id-string', vo: { ...base, categoryId: String(categoryId) } },
      { name: 'top-only', vo: { ...base, category: undefined, categoryId, categoryIdPath: category.categoryIdPath, categoryName: category.categoryName } },
      { name: 'category-array', vo: { ...base, category: [category], categoryId } },
      { name: 'category-id-object', vo: { ...base, category: { categoryId }, categoryId } },
      { name: 'category-path-array', vo: { ...base, categoryId, categoryIdPath: String(category.categoryIdPath || '').split(',').filter(Boolean).map(Number), categoryName: category.categoryName } },
      { name: 'category-name-path-array', vo: { ...base, categoryId, categoryNamePath: String(category.categoryNamePath || '').split(',').filter(Boolean) } },
      { name: 'category-keep-only', vo: { ...base, category } },
      { name: 'taglist-original', vo: { ...base, category, categoryId, tagList: rawTags } },
      { name: 'taglist-number-array', vo: { ...base, category, categoryId, tagList: tagIds } },
      { name: 'taglist-id-object', vo: { ...base, category, categoryId, tagList: tagIds.map(id => ({ tagId: { id } })) } },
      { name: 'taglist-id-flat', vo: { ...base, category, categoryId, tagList: tagIds.map(id => ({ tagId: id })) } },
      { name: 'taglist-id-name', vo: { ...base, category, categoryId, tagList: rawTags.map(item => ({ tagId: Number(item?.tag?.tagId?.id || 0), name: String(item?.tag?.name || '') })) } },
      { name: 'taglist-id-only', vo: { ...base, category, categoryId, tagList: tagIds.map(id => ({ id })) } },
    ]
    const results = []
    for (const variant of variants) {
      const payload = { uniProductVo: variant.vo, itemProductType: 1, bizEntrance: 'pc-poi-unisave', extendInfo: { applyRecordIds: [] } }
      try {
        const result = await this.prevalidateProductPayload(storeId, payload)
        const data = result?.pre?.data
        const error = data?.validationErrorDetails?.[0]?.errorMsg || result?.pre?.message || ''
        results.push({ name: variant.name, code: result?.pre?.code, isLegal: data?.isLegal, error, messages: data?.validationErrorDetails || [] })
      } catch (error) {
        results.push({ name: variant.name, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { storeId, spuId, category, results }
  }

  async probeProductFieldPayload(storeId, spuId, field, values) {
    await this.ensureProductPage(storeId)
    const template = await this.freshProductSavePayload(storeId, spuId)
    const allowed = new Set(['saleType', 'shippingTimeX', 'buyNotice', 'unconditionalReturnPrompt', 'sellPointAvailableTimes'])
    if (!allowed.has(field)) throw new UserError('不支持的字段探针：' + field)
    const list = Array.isArray(values) ? values : []
    const results = []
    for (const value of list) {
      const payload = JSON.parse(JSON.stringify(template))
      payload.uniProductVo[field] = value
      try {
        const result = await this.prevalidateProductPayload(storeId, payload)
        const data = result?.pre?.data
        results.push({ value, code: result?.pre?.code, isLegal: data?.isLegal, error: data?.validationErrorDetails?.[0]?.errorMsg || result?.pre?.message || '' })
      } catch (error) {
        results.push({ value, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { storeId, spuId, field, results }
  }

  async saveProductVo(storeId, vo) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const payload = { uniProductVo: vo, itemProductType: 1, bizEntrance: 'pc-poi-unisave', extendInfo: { applyRecordIds: [] } }
    const json = JSON.stringify(payload)
    const expression = `(async () => {
      if (!window.H5guard || !window.H5guard.sign) return { stage: 'sign-missing' };
      const jsonStr = ${JSON.stringify(json)};
      const preSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniPreValidate', data: jsonStr });
      const preRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniPreValidate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, preSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const pre = await preRes.json().catch(() => null);
      if (!pre || pre.code !== 0) return { stage: 'preValidate', pre };
      const saveSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniSaveOrUpdate', data: jsonStr });
      const saveRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniSaveOrUpdate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, saveSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const save = await saveRes.json().catch(() => null);
      return { stage: save && save.code === 0 ? 'saved' : 'save', pre, save };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
    return result && result.result ? result.result.value : null
  }

  async fetchCategoryAttrValues(storeId, categoryId) {
    const session = this.sessionFor(storeId)
    const store = this.findStore(storeId)
    const expression = `(async () => {
      const res = await fetch('/reuse/sc/product/retail/r/getCategoryAttrValues?categoryId=${encodeURIComponent(categoryId)}&wmPoiId=${encodeURIComponent(store.platformStoreId || '')}&yodaReady=h5&csecplatform=4&csecversion=3.2.1', { credentials: 'include' });
      let json = null; try { json = await res.json(); } catch {}
      return { status: res.status, json };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 30000 })
    const value = result && result.result ? result.result.value : null
    return value && value.json ? value.json.data : null
  }

  async readProductAttributeOptions(storeId, spuId) {
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo || {}
    const categoryId = vo.category?.categoryId || vo.categoryId || 0
    const valuesData = await this.fetchCategoryAttrValues(storeId, categoryId)
    const valueList = Array.isArray(valuesData?.attrAndValueList) ? valuesData.attrAndValueList : []
    const attributes = (vo.categoryAttr || []).map(attr => {
      const option = valueList.find(item => String(item.attrId) === String(attr.code) || item.attrName === attr.name)
      return {
        code: attr.code || 0,
        name: attr.name || '',
        required: attr.productPropMeta?.required || 0,
        inputType: attr.productPropMeta?.inputType || 1,
        optionMaxSize: attr.productPropMeta?.optionMaxSize || 0,
        currentValues: (attr.productPropValues || []).map(value => value.value).filter(Boolean),
        allowedValues: (option?.valueList || []).map(value => ({ valueId: value.valueId, value: value.value })),
      }
    })
    return { storeId, spuId, categoryId, attributes }
  }

  async updateProductAttributes(storeId, spuId, attributes) {
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const options = await this.readProductAttributeOptions(storeId, spuId)
    for (const patch of Array.isArray(attributes) ? attributes : []) {
      const attr = (vo.categoryAttr || []).find(item => item.name === patch.name)
      if (!attr) throw new UserError(`商品不支持属性：${patch.name}`)
      const option = options.attributes.find(item => item.name === patch.name)
      const names = Array.isArray(patch.valueNames) ? patch.valueNames : [patch.value]
      const allowed = option?.allowedValues || []
      const chosen = []
      for (const name of names) {
        if (!name) continue
        const hit = allowed.find(item => item.value === name)
        if (hit) chosen.push(hit)
        else if (option && option.inputType === 10 && String(name).trim()) chosen.push({ valueId: 0, value: String(name).trim() })
        else throw new UserError(`属性值不在平台可选范围：${name}`)
      }
      if (chosen.length === 0) throw new UserError(`属性值不能为空：${patch.name}`)
      const currentValues = (attr.productPropValues || []).map(value => value.value).filter(Boolean)
      const requestedValues = [...new Set(chosen.map(item => item.value))]
      if (currentValues.length > 1 && requestedValues.length < currentValues.length && patch.allowRemove !== true) {
        throw new UserError(`多值属性必须保留完整值集：${patch.name}（当前 ${currentValues.length} 个值，提交 ${requestedValues.length} 个）`)
      }
      attr.productPropValues = chosen.map((item, index) => ({
        id: item.valueId || 0,
        value: item.value,
        picUrl: null,
        sequence: index,
        isDefault: 0,
        remark: null,
        valueExtend: null,
        description: null,
        sell_status: 0,
      }))
    }
    // 真实 uniSaveOrUpdate 请求里 tagList 只保留 {tag:{tagId:{id},name}}，
    // 详情返回的 tagPath/tagSort 等展示字段会导致“传入的标签均不存在”。
    const normalizedTags = (Array.isArray(vo.tagList) ? vo.tagList : []).map(item => {
      const tag = item?.tag || item || {}
      const id = Number(tag?.tagId?.id || tag?.tagId || tag?.id || item?.tagId?.id || 0)
      const name = String(tag?.name || item?.name || '')
      return id ? { tag: { tagId: { id }, name } } : null
    }).filter(Boolean)
    vo.tagList = normalizedTags
    // 真实请求的 category 只有 categoryId，不携带完整分类树或顶层 categoryId。
    const categoryId = vo.category?.categoryId || vo.categoryId || 0
    vo.category = categoryId ? { categoryId } : vo.category
    delete vo.categoryId
    delete vo.categoryIdPath
    delete vo.categoryName
    delete vo.categoryNamePath
    // 平台编辑页真实保存只提交白名单字段；把 uniDetail 的只读/展示字段一起回传，
    // 保存阶段会触发标签校验异常。按真实请求裁剪。
    const saveKeys = ['name', 'productTextDesc', 'productPicDesc', 'sellingPoint', 'guideLongTitle', 'guideMidTitle', 'buyNotice', 'relRecommendRule', 'saleAttrLimit', 'sellStatus', 'missingRequiredInfo', 'educationPricing', 'sellPointAvailableTimes', 'shippingTimeX', 'cloudWarehousePic', 'saleType', 'deliveryTime', 'deliveryEndTime', 'combinationLabel', 'combinationSkus', 'skuSellCount', 'totalSellCount', 'minPrice', 'totalStock', 'relSupplierCount', 'recommendAvailableTime', 'platformStopSellTips', 'merchantExtendInfo', 'spuId', 'tagList', 'labels', 'basePic', 'guidePic', 'videoVo', 'categoryAttr', 'saleAttr', 'customAttr', 'bindAttr', 'saleAttrSpecPicList', 'skus', 'category']
    const saveVo = {}
    for (const key of saveKeys) if (vo[key] !== undefined) saveVo[key] = vo[key]
    let save = await this.saveProductVo(storeId, saveVo)
    if (save?.save?.code === 1 && /标签/.test(String(save.save.message || ''))) {
      const template = await this.getSaveTemplate(storeId, spuId)
      if (template?.uniProductVo) {
        const tvo = JSON.parse(JSON.stringify(template.uniProductVo))
        tvo.categoryAttr = vo.categoryAttr
        tvo.tagList = vo.tagList
        tvo.category = vo.category
        tvo.name = vo.name || tvo.name
        tvo.spuId = vo.spuId || tvo.spuId
        save = await this.saveProductPayload(storeId, { ...template, uniProductVo: tvo })
      }
    }
    await new Promise(resolve => setTimeout(resolve, 1800))
    const after = await this.readProductAttributeOptions(storeId, spuId)
    return { storeId, spuId, stage: save?.stage || 'unknown', save, attributes: after.attributes }
  }

  async batchUpdateAttributes(items, attributes) {
    const list = Array.isArray(items) ? items.slice(0, 50) : []
    if (list.length === 0) throw new UserError('请选择商品')
    if (!Array.isArray(attributes) || attributes.length === 0) throw new UserError('请选择属性')
    const results = []
    for (const item of list) {
      try {
        const result = await this.updateProductAttributes(String(item.storeId || ''), item.spuId, attributes)
        results.push({ storeId: item.storeId, spuId: item.spuId, ok: result.stage === 'saved', stage: result.stage, message: result.save?.save?.message || result.save?.pre?.message || '', attributes: result.attributes })
      } catch (error) {
        results.push({ storeId: item.storeId, spuId: item.spuId, ok: false, message: error instanceof Error ? error.message : String(error) })
      }
    }
    const checked = results.map(item => {
      const expected = attributes
      const actual = item.attributes || []
      const matches = expected.every(patch => {
        const attr = actual.find(candidate => candidate.name === patch.name)
        if (!attr) return false
        const expectedValues = [...new Set((patch.valueNames || []).filter(Boolean))].sort()
        const actualValues = [...new Set(attr.currentValues || [])].sort()
        return expectedValues.length === actualValues.length && expectedValues.every((value, index) => value === actualValues[index])
      })
      return {
        storeId: item.storeId,
        spuId: item.spuId,
        ok: item.ok && matches,
        expected,
        actual: actual.map(attr => ({ name: attr.name, values: attr.currentValues })),
        message: item.message || '',
      }
    })
    const storeIds = [...new Set(list.map(item => String(item.storeId || '')).filter(Boolean))]
    const verification = {
      checked,
      okCount: checked.filter(item => item.ok).length,
      failed: checked.filter(item => !item.ok),
      snapshots: storeIds.map(storeId => ({ storeId, ok: true, mode: 'detail', count: list.filter(item => String(item.storeId) === storeId).length })),
    }
    const result = { action: 'attributes', attributes, results, okCount: results.filter(item => item.ok).length, count: list.length, verification }
    await this.appendProductWriteLog({ action: 'attributes', value: attributes, beforeItems: [], results, okCount: result.okCount, count: result.count, verification })
    return result
  }

  async verifyAttributeIdempotency(storeId, spuId) {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
    const detail = await this.readProductDetail(storeId, spuId)
    const vo = detail?.data?.uniProductVo
    if (!vo) throw new UserError('商品详情缺少 uniProductVo')
    const before = (vo.categoryAttr || []).map(attr => ({
      attrId: attr.attrId || attr.id || 0,
      name: attr.name || '',
      values: (attr.productPropValues || []).map(value => value.value).filter(Boolean),
    }))
    const payload = { uniProductVo: vo, itemProductType: 1, bizEntrance: 'pc-poi-unisave', extendInfo: { applyRecordIds: [] } }
    const json = JSON.stringify(payload)
    const expression = `(async () => {
      if (!window.H5guard || !window.H5guard.sign) return { stage: 'sign-missing' };
      const jsonStr = ${JSON.stringify(json)};
      const preSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniPreValidate', data: jsonStr });
      const preRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniPreValidate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, preSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const pre = await preRes.json().catch(() => null);
      if (!pre || pre.code !== 0) return { stage: 'preValidate', pre };
      const saveSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniSaveOrUpdate', data: jsonStr });
      const saveRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniSaveOrUpdate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, saveSign.headers || {}), body: jsonStr, credentials: 'include'
      });
      const save = await saveRes.json().catch(() => null);
      return { stage: save && save.code === 0 ? 'saved' : 'save', pre, save };
    })()`
    const result = await session.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
    const value = result && result.result ? result.result.value : null
    await new Promise(resolve => setTimeout(resolve, 2200))
    const afterDetail = await this.readProductDetail(storeId, spuId)
    const afterVo = afterDetail?.data?.uniProductVo || {}
    const after = (afterVo.categoryAttr || []).map(attr => ({
      attrId: attr.attrId || attr.id || 0,
      name: attr.name || '',
      values: (attr.productPropValues || []).map(item => item.value).filter(Boolean),
    }))
    return {
      storeId,
      spuId,
      stage: value ? value.stage : 'no-result',
      response: value,
      unchanged: JSON.stringify(before) === JSON.stringify(after),
      before,
      after,
    }
  }

  storeIdentity(storeId) {
    const store = this.findStore(storeId)
    const physical = (this.physicalStores || []).find(item => item.id === store.physicalStoreId) || null
    const platformLabel = store.platform === 'meituan' ? '美团外卖'
      : store.platform === 'eleme' ? '淘宝闪购'
        : store.platform === 'jd' ? '京东'
          : store.platform === 'douyin' ? '抖音'
            : (store.platform || '')
    const displayName = [store.name, physical?.name && physical.name !== store.name ? '发货:' + physical.name : ''].filter(Boolean).join(' · ')
    return {
      displayName,
      storeId: store.id,
      logicalPid: store.logicalPid || '',
      name: store.name || '',
      platform: store.platform || '',
      platformLabel,
      platformStoreId: store.platformStoreId || '',
      brandName: store.brandName || '',
      accountName: store.account?.loginName || '',
      physicalStoreId: store.physicalStoreId || '',
      physicalStoreName: physical?.name || '',
      color: store.color || '#c2a06b',
    }
  }

  async focusStore(storeId, target = 'main', url = '') {
    const session = this.sessionFor(storeId)
    if (session.state !== 'running') await this.startStore(storeId)
    const identity = this.storeIdentity(storeId)
    // 页面卡住时不要让工具无限等待；8 秒内没完成就明确返回超时。
    let timer = null
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new UserError('切换画面超时（8s），请重试或重载该店')), 8000)
      if (typeof timer.unref === 'function') timer.unref()
    })
    try {
      const result = await Promise.race([
        session.focus(target === 'im' ? 'im' : 'main', url, identity),
        timeout,
      ])
      return { store: session.publicState(), identity, ...result }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async aggregateProducts(options = {}) {
    const scopedStores = this.productScopeStores(options)
    const groups = new Map()
    let syncedStores = 0
    let products = 0
    let strongProducts = 0
    let weakProducts = 0
    let noIdentity = 0
    for (const store of scopedStores) {
      let payload = null
      try {
        payload = JSON.parse(await fsp.readFile(path.join(this.productDir, `${sanitizeCredentialId(store.id)}.json`), 'utf8'))
      } catch {
        continue
      }
      if (!payload || !Array.isArray(payload.products)) continue
      syncedStores += 1
      for (const product of payload.products) {
        products += 1
        const name = String(product.name || '').trim()
        if (!name) { noIdentity += 1; continue }
        const hasCode = Boolean(String(product.upcCode || product.spuCode || '').trim())
        if (hasCode) strongProducts += 1
        else weakProducts += 1
        const key = name.toLowerCase().replace(/[\s\-_/\\|,，。.!！?？【】\[\]()（）]+/g, '')
        if (!key) { noIdentity += 1; continue }
        if (!groups.has(key)) {
          groups.set(key, {
            key,
            name,
            productCount: 0,
            storeIds: new Set(),
            prices: [],
            totalStock: 0,
            strongCount: 0,
            weakCount: 0,
            categories: new Set(),
            products: [],
            aliasKeys: [],
          })
        }
        const group = groups.get(key)
        group.productCount += 1
        group.storeIds.add(store.id)
        group.prices.push(Number(product.price) || 0)
        group.totalStock += Number(product.stock) || 0
        if (hasCode) group.strongCount += 1
        else group.weakCount += 1
        if (product.category) group.categories.add(product.category)
        group.products.push({
          storeId: store.id,
          storeName: store.name,
          platform: store.platform,
          spuId: product.id || 0,
          productName: product.name || name,
          price: Number(product.price) || 0,
          stock: Number(product.stock) || 0,
          sellStatus: Number(product.sellStatus) || 0,
          strong: hasCode,
          skus: Array.isArray(product.skus) ? product.skus : [],
        })
      }
    }
    const aliases = await this.loadProductAliases()
    const mergedGroups = new Map()
    for (const group of groups.values()) {
      const targetKey = this.resolveProductAlias(group.key, aliases)
      const targetName = (groups.get(targetKey) || group).name
      if (!mergedGroups.has(targetKey)) {
        mergedGroups.set(targetKey, {
          ...group,
          key: targetKey,
          name: targetName,
          storeIds: new Set(group.storeIds),
          prices: [...group.prices],
          categories: new Set(group.categories),
          products: [...group.products],
          aliasKeys: [...(group.aliasKeys || [])],
        })
      } else {
        this.mergeProductGroups(mergedGroups.get(targetKey), group)
      }
    }
    const storeNames = new Map(this.stores.map(store => [store.id, store.name]))
    const list = [...mergedGroups.values()].map(group => {
      const prices = group.prices.filter(value => value > 0)
      return {
        key: group.key,
        name: group.name,
        productCount: group.productCount,
        storeCount: group.storeIds.size,
        stores: [...group.storeIds].map(id => ({ id, name: storeNames.get(id) || id })),
        minPrice: prices.length ? Math.min(...prices) : 0,
        maxPrice: prices.length ? Math.max(...prices) : 0,
        totalStock: group.totalStock,
        strongCount: group.strongCount,
        weakCount: group.weakCount,
        categories: [...group.categories],
        products: group.products,
        aliasKeys: [...new Set(group.aliasKeys || [])],
      }
    }).sort((a, b) => b.productCount - a.productCount || b.storeCount - a.storeCount || a.name.localeCompare(b.name))
    return {
      updatedAt: now(),
      scope: { kind: options.scope === 'platform' || options.scope === 'physical' || options.scope === 'unbound' ? options.scope : 'all', platform: options.platform || '', physicalStoreId: options.physicalStoreId || '' },
      summary: {
        stores: scopedStores.length,
        syncedStores,
        products,
        strongProducts,
        weakProducts,
        noIdentity,
        aliases: Object.keys(aliases).length,
        groups: list.length,
        crossStoreGroups: list.filter(group => group.storeCount > 1).length,
        crossStoreProducts: list.filter(group => group.storeCount > 1).reduce((sum, group) => sum + group.productCount, 0),
        singleStoreGroups: list.filter(group => group.storeCount === 1).length,
        priceVariantGroups: list.filter(group => group.storeCount > 1 && group.minPrice !== group.maxPrice).length,
        weakGroups: list.filter(group => group.storeCount > 1 && group.weakCount > 0).length,
      },
      groups: list,
    }
  }

  async loadExportTemplates() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.exportTemplateFile, 'utf8'))
      const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.templates) ? raw.templates : []
      return list.filter(item => item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim()).slice(0, 10)
    } catch {
      return []
    }
  }

  async saveExportTemplates(templates) {
    const list = (Array.isArray(templates) ? templates : [])
      .filter(item => item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim())
      .slice(0, 10)
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.exportTemplateFile, JSON.stringify({ version: 1, updatedAt: now(), templates: list }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return list
  }

  async loadExportTasks() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.exportTaskFile, 'utf8'))
      return (Array.isArray(raw) ? raw : raw && Array.isArray(raw.tasks) ? raw.tasks : []).slice(0, 100)
    } catch {
      return []
    }
  }

  async recordExportTask(task) {
    const tasks = [task, ...(await this.loadExportTasks())].slice(0, 100)
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.exportTaskFile, JSON.stringify({ version: 1, updatedAt: now(), tasks }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return tasks
  }

  async clearExportTasks() {
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.exportTaskFile, JSON.stringify({ version: 1, updatedAt: now(), tasks: [] }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async exportProductMaster(format = 'csv', options = {}, level = 'group', settings = {}) {
    const aggregate = await this.aggregateProducts(options)
    const scope = aggregate.scope
    const requestedFields = Array.isArray(settings.fields) ? settings.fields.map(value => String(value)) : []
    const keyword = String(settings.keyword || '').trim().toLowerCase()
    const category = String(settings.category || '').trim()
    const storeId = String(settings.storeId || '').trim()
    const match = group => {
      if (storeId && !(group.stores || []).some(store => store.id === storeId)) return false
      if (category && !(group.categories || []).includes(category)) return false
      if (keyword) {
        const haystack = [group.name, ...(group.aliasKeys || []), ...(group.categories || [])].join(' ').toLowerCase()
        if (!haystack.includes(keyword)) return false
      }
      return true
    }
    const rawGroups = aggregate.groups.filter(match)
    const groupRows = rawGroups.map(group => {
      const products = storeId ? (group.products || []).filter(product => product.storeId === storeId) : (group.products || [])
      if (storeId && products.length === 0) return null
      const prices = products.map(product => Number(product.price) || 0).filter(value => value > 0)
      const stores = storeId
        ? [...new Map(products.map(product => [product.storeId, { id: product.storeId, name: product.storeName }])).values()]
        : (group.stores || [])
      return {
        key: group.key,
        name: group.name,
        aliases: group.aliasKeys || [],
        storeCount: storeId ? stores.length : group.storeCount,
        productCount: storeId ? products.length : group.productCount,
        minPrice: storeId ? (prices.length ? Math.min(...prices) : 0) : group.minPrice,
        maxPrice: storeId ? (prices.length ? Math.max(...prices) : 0) : group.maxPrice,
        totalStock: storeId ? products.reduce((sum, product) => sum + (Number(product.stock) || 0), 0) : group.totalStock,
        categories: storeId ? [...new Set(products.map(product => product.category).filter(Boolean))] : (group.categories || []),
        stores: stores.map(store => store.name),
        strongCount: storeId ? products.filter(product => product.strong).length : group.strongCount,
        weakCount: storeId ? products.filter(product => !product.strong).length : group.weakCount,
      }
    }).filter(Boolean)
    const stamp = Date.now()
    const suffix = scope.kind === 'platform' ? `-${sanitizeCredentialId(scope.platform || 'platform')}` : scope.kind === 'physical' ? `-${sanitizeCredentialId(scope.physicalStoreId || 'physical')}` : scope.kind === 'unbound' ? '-unbound' : ''
    const groupFieldDefs = [
      { key: 'key', label: '商品组ID', get: row => row.key },
      { key: 'name', label: '规范商品名', get: row => row.name },
      { key: 'aliases', label: '归并别名', get: row => row.aliases.join(' | ') },
      { key: 'storeCount', label: '门店数', get: row => row.storeCount },
      { key: 'productCount', label: '商品数', get: row => row.productCount },
      { key: 'minPrice', label: '最低价', get: row => row.minPrice },
      { key: 'maxPrice', label: '最高价', get: row => row.maxPrice },
      { key: 'totalStock', label: '总库存', get: row => row.totalStock },
      { key: 'categories', label: '类目', get: row => row.categories.join(' | ') },
      { key: 'stores', label: '门店', get: row => row.stores.join(' | ') },
      { key: 'strongCount', label: '强身份商品数', get: row => row.strongCount },
      { key: 'weakCount', label: '弱身份商品数', get: row => row.weakCount },
    ]
    const skuRows = []
    if (level === 'sku') {
      for (const group of rawGroups) {
        for (const product of group.products || []) {
          if (storeId && product.storeId !== storeId) continue
          const skus = Array.isArray(product.skus) && product.skus.length > 0 ? product.skus : [{ id: 0, spec: '', price: product.price, stock: product.stock, upcCode: '', sourceFoodCode: '', sellStatus: product.sellStatus }]
          for (const sku of skus) {
            skuRows.push({
              groupKey: group.key,
              groupName: group.name,
              aliases: group.aliasKeys || [],
              storeId: product.storeId,
              storeName: product.storeName,
              platform: product.platform,
              spuId: product.spuId || 0,
              productName: product.productName || group.name,
              skuId: sku.id || 0,
              spec: sku.spec || '',
              price: sku.price || 0,
              stock: sku.stock || 0,
              upcCode: sku.upcCode || '',
              sourceFoodCode: sku.sourceFoodCode || '',
              sellStatus: sku.sellStatus || 0,
              strong: product.strong === true,
            })
          }
        }
      }
    }
    const skuFieldDefs = [
      { key: 'groupKey', label: '商品组ID', get: row => row.groupKey },
      { key: 'groupName', label: '规范商品名', get: row => row.groupName },
      { key: 'aliases', label: '归并别名', get: row => row.aliases.join(' | ') },
      { key: 'storeName', label: '门店', get: row => row.storeName },
      { key: 'platform', label: '平台', get: row => row.platform },
      { key: 'spuId', label: 'SPU ID', get: row => row.spuId },
      { key: 'productName', label: '商品名', get: row => row.productName },
      { key: 'skuId', label: 'SKU ID', get: row => row.skuId },
      { key: 'spec', label: '规格', get: row => row.spec },
      { key: 'price', label: '价格', get: row => row.price },
      { key: 'stock', label: '库存', get: row => row.stock },
      { key: 'upcCode', label: 'UPC/货号', get: row => row.upcCode || row.sourceFoodCode },
      { key: 'sellStatus', label: '上下架', get: row => row.sellStatus },
      { key: 'strong', label: '强身份', get: row => row.strong ? '是' : '否' },
    ]
    const defs = level === 'sku' ? skuFieldDefs : groupFieldDefs
    const requested = requestedFields.filter(key => defs.some(def => def.key === key))
    const selectedDefs = requested.length > 0 ? defs.filter(def => requested.includes(def.key)) : defs
    const selectedKeys = selectedDefs.map(def => def.key)
    const escape = value => {
      const text = String(value == null ? '' : value)
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
    }
    const rows = level === 'sku' ? skuRows : groupRows
    if (format === 'json') {
      const payloadRows = rows.map(row => {
        const out = {}
        for (const def of selectedDefs) out[def.key] = def.get(row)
        return out
      })
      return {
        filename: `${level === 'sku' ? 'product-skus' : 'products'}${suffix}-${stamp}.json`,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          exportedAt: new Date().toISOString(),
          scope,
          level,
          fields: selectedKeys,
          filters: { keyword, category, storeId },
          summary: aggregate.summary,
          [level === 'sku' ? 'rows' : 'groups']: payloadRows,
        }, null, 2),
        rowCount: rows.length,
      }
    }
    const lines = [selectedDefs.map(def => def.label).join(',')]
    for (const row of rows) {
      lines.push(selectedDefs.map(def => escape(def.get(row))).join(','))
    }
    return {
      filename: `${level === 'sku' ? 'product-skus' : 'products'}${suffix}-${stamp}.csv`,
      contentType: 'text/csv; charset=utf-8',
      body: `\ufeff${lines.join('\r\n')}`,
      rowCount: rows.length,
    }
  }

  async syncAllProducts() {
    const results = []
    for (const store of this.stores) {
      if (store.platform !== 'meituan') continue
      try {
        results.push(await this.syncStoreProducts(store.id))
      } catch (error) {
        results.push({ storeId: store.id, error: error instanceof Error ? error.message : String(error) })
      }
    }
    const aggregate = await this.aggregateProducts()
    return { results, aggregate }
  }

  async readCollectionDiff(storeId) {
    const history = await this.readCollectionHistory(storeId, 2)
    if (history.length < 2) return { available: false, from: null, to: null, changes: [] }
    return {
      available: true,
      from: history[1].at,
      to: history[0].at,
      changes: this.computeCollectionDiff(history[1], history[0]),
    }
  }

  async setStoreSchedule(id, patch) {
    await this.ready
    const store = this.findStore(id)
    store.schedule = normalizeSchedule({
      ...normalizeSchedule(store.schedule),
      ...(patch && typeof patch === 'object' ? patch : {}),
    })
    await this.persist()
    const session = this.sessions.get(id)
    if (session) this.emitState(session)
    this.emitInventory()
    return this.storeView(store)
  }

  /** 定时采集：按 store.schedule 判断是否到期；只在店铺运行中执行。 */
  async checkSchedules() {
    if (this.disposed || this.scheduleRunning) return
    this.scheduleRunning = true
    try {
      for (const store of [...scopedStores]) {
        const schedule = normalizeSchedule(store.schedule)
        if (!schedule.enabled) continue
        const session = this.sessions.get(store.id)
        if (!session || session.state !== 'running') continue
        if (schedule.lastRunAt && now() - schedule.lastRunAt < schedule.intervalMinutes * 60_000) continue
        try {
          await this.collectStore(store.id, {})
          store.schedule = normalizeSchedule({
            ...schedule,
            lastRunAt: now(),
            lastStatus: 'ok',
            lastError: '',
          })
        } catch (error) {
          store.schedule = normalizeSchedule({
            ...schedule,
            lastRunAt: now(),
            lastStatus: 'error',
            lastError: error instanceof Error ? error.message : String(error),
          })
        }
        await this.persist()
        const current = this.sessions.get(store.id)
        if (current) this.emitState(current)
      }
    } finally {
      this.scheduleRunning = false
    }
  }

  // ---- account manager（渠道店铺登录管理器） ------------------------------

  credentialKey(storeId) {
    return assertCredentialKey(`merchant-browser-wall/${sanitizeCredentialId(storeId)}`)
  }

  /** 写共享凭据前留一份只读备份，便于失败时人工回滚。 */
  async backupCredentialStore() {
    const file = path.join(os.homedir(), '.dsh', '.credentials.yaml')
    try {
      await fsp.access(file)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      await fsp.copyFile(file, `${file}.bak-${stamp}`)
    } catch {}
  }

  async readSecret(storeId) {
    if (this.credentials) {
      try {
        const record = await this.credentials.readRecord(this.credentialKey(storeId))
        if (record && record.kind === 'api-key' && typeof record.key === 'string' && record.key !== '') return record.key
        if (record && record.kind === 'grant' && record.payload && typeof record.payload === 'object') {
          const payload = record.payload
          if (typeof payload.password === 'string' && payload.password !== '') return payload.password
        }
      } catch {}
    }
    const fallback = await this.loadSecretFallback()
    return typeof fallback[storeId] === 'string' && fallback[storeId] !== '' ? fallback[storeId] : ''
  }

  async writeSecret(storeId, value) {
    if (typeof value !== 'string' || value === '') throw new UserError('密码不能为空')
    const key = this.credentialKey(storeId)
    // 双保险：即使调用方/测试篡改了 credentialKey，也必须在落盘前拒绝非法键。
    assertCredentialKey(key)
    let stored = false
    if (this.credentials) {
      await this.backupCredentialStore()
      try {
        await this.credentials.modifyRecord(key, async () => ({ kind: 'api-key', key: value }))
        stored = true
      } catch (error) {
        // 共享启动态写入失败必须让用户看见；不静默回退到 secrets.json。
        throw new UserError(`密码保存失败：凭据服务拒绝写入（${error instanceof Error ? error.message : String(error)}）`)
      }
    }
    if (!stored) {
      const fallback = await this.loadSecretFallback()
      fallback[storeId] = value
      await this.saveSecretFallback(fallback)
    }
    this.hasSecret.set(storeId, true)
    return { secretConfigured: true }
  }

  async deleteSecret(storeId) {
    if (this.credentials) {
      try {
        await this.credentials.deleteRecord(this.credentialKey(storeId))
      } catch {}
    }
    const fallback = await this.loadSecretFallback()
    if (fallback[storeId] !== undefined) {
      delete fallback[storeId]
      await this.saveSecretFallback(fallback)
    }
    this.hasSecret.delete(storeId)
    return { secretConfigured: false }
  }

  async loadSecretFallback() {
    if (this.secretFallback !== null) return this.secretFallback
    try {
      const parsed = JSON.parse(await fsp.readFile(this.secretsFile, 'utf8'))
      this.secretFallback = parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      this.secretFallback = {}
    }
    return this.secretFallback
  }

  async saveSecretFallback(value) {
    this.secretFallback = value
    try {
      await fsp.writeFile(this.secretsFile, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
    } catch (error) {
      log('write secrets fallback failed', error)
      throw new UserError('密码保存失败：无法写入本地 secrets.json')
    }
  }

  async syncSecretFlags() {
    this.hasSecret.clear()
    const fallback = await this.loadSecretFallback()
    for (const store of this.stores) {
      let configured = typeof fallback[store.id] === 'string' && fallback[store.id] !== ''
      if (this.credentials) {
        try {
          const record = await this.credentials.readRecord(this.credentialKey(store.id))
          if (record) configured = true
        } catch {}
      }
      if (configured) this.hasSecret.set(store.id, true)
    }
  }

  async setAccount(id, patch) {
    await this.ready
    const store = this.findStore(id)
    const next = normalizeAccount({ ...normalizeAccount(store.account), ...(patch && typeof patch === 'object' ? patch : {}) })
    next.updatedAt = now()
    store.account = next
    // 允许在同一个「编辑渠道」请求里同时更新对外品牌名、平台门店 ID 与挂载的发货门店。
    if (patch && typeof patch.brandName === 'string') store.brandName = patch.brandName.trim()
    if (patch && Array.isArray(patch.aliases)) store.aliases = normalizeAliases(patch.aliases)
    if (patch && typeof patch.platformStoreId === 'string') store.platformStoreId = patch.platformStoreId.trim()
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'physicalStoreId')) {
      store.physicalStoreId = this.resolvePhysicalStoreId(patch.physicalStoreId)
    }
    await this.persist()
    const session = this.sessions.get(id)
    if (session) this.emitState(session)
    this.emitInventory()
    return this.storeView(store)
  }

  async setStoreSecret(id, value) {
    await this.ready
    this.findStore(id)
    const result = await this.writeSecret(id, value)
    const session = this.sessions.get(id)
    if (session) this.emitState(session)
    this.emitInventory()
    return { store: this.storeView(this.findStore(id)), ...result }
  }

  async clearStoreSecret(id) {
    await this.ready
    this.findStore(id)
    const result = await this.deleteSecret(id)
    const session = this.sessions.get(id)
    if (session) this.emitState(session)
    this.emitInventory()
    return { store: this.storeView(this.findStore(id)), ...result }
  }

  /** 把登记的账号/密码通过 CDP 输入到该店浏览器当前聚焦的输入框（密码永不出 Host）。 */
  async fillStore(id, field) {
    await this.ready
    const store = this.findStore(id)
    const session = this.sessionFor(id)
    if (session.state !== 'running' || !session.cdp) throw new UserError('店铺浏览器未运行，请先启动店铺')
    let text = ''
    if (field === 'login') {
      if (!store.account.loginName) throw new UserError('尚未登记登录账号')
      text = store.account.loginName
    } else if (field === 'password') {
      text = await this.readSecret(id)
      if (!text) throw new UserError('尚未保存密码')
    } else {
      throw new UserError(`未知的填充字段：${String(field)}`)
    }
    const focused = await session.cdp.send('Runtime.evaluate', {
      expression:
        '(function(){var el=document.activeElement;if(!el||el===document.body)return "";var tag=el.tagName;if(tag!=="INPUT"&&tag!=="TEXTAREA"&&!el.isContentEditable)return "";return tag+"|"+(el.id||el.name||"");})()',
      returnByValue: true,
    })
    if (!focused?.result?.value) throw new UserError('请先在浏览器画面里点击要填入的输入框')
    await session.cdp.send('Input.insertText', { text })
    return { field, length: text.length }
  }

  // ---- serialized operations --------------------------------------------

  queue(operation) {
    const run = this.lock.then(operation, operation)
    this.lock = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  startStore(id) {
    return this.queue(async () => {
      await this.ready
      const session = this.sessionFor(id)
      if (session.state === 'running') return session.publicState()
      await session.launch()
      return session.publicState()
    })
  }

  stopStore(id) {
    return this.queue(async () => {
      await this.ready
      const session = this.sessions.get(id)
      if (!session) return this.storeView(this.findStore(id))
      await session.stop()
      return session.publicState()
    })
  }

  reloadStore(id) {
    return this.queue(async () => {
      await this.ready
      const session = this.sessionFor(id)
      if (session.state !== 'running') await session.launch()
      else await session.reload()
      return session.publicState()
    })
  }

  backStore(id) {
    return this.queue(async () => {
      await this.ready
      const session = this.sessionFor(id)
      if (session.state !== 'running') throw new UserError('浏览器尚未运行')
      return session.back()
    })
  }

  navigateStore(id, url) {
    return this.queue(async () => {
      await this.ready
      const session = this.sessionFor(id)
      if (session.state !== 'running') {
        const store = this.findStore(id)
        if (!isHttpUrl(url)) throw new UserError('店铺地址必须是 http/https URL')
        store.url = url
        await this.persist()
        this.emitInventory()
        return this.storeView(store)
      }
      return session.navigate(url)
    })
  }

  clearStore(id) {
    return this.queue(async () => {
      await this.ready
      const session = this.sessionFor(id)
      await session.clearData()
      return session.publicState()
    })
  }

  autostartStore(id) {
    return this.queue(async () => {
      await this.ready
      const store = this.findStore(id)
      const session = this.sessionFor(id)
      if (store.autoStart && session.state === 'stopped') await session.launch()
      return session.publicState()
    })
  }

  async dispatchInput(id, event) {
    await this.ready
    const session = this.sessions.get(id)
    if (!session || session.state !== 'running') return
    await session.dispatchInput(event)
  }

  persistLogin(id) {
    return this.queue(async () => {
      await this.ready
      const session = this.sessions.get(id)
      if (!session || session.state !== 'running') throw new UserError('浏览器尚未运行')
      return session.persistSessionCookies()
    })
  }

  snapshot(id) {
    const session = this.sessions.get(id)
    return session?.lastFrame || null
  }

  // ---- events ------------------------------------------------------------

  onFrame(listener) {
    this.emitter.on('frame', listener)
    return () => this.emitter.off('frame', listener)
  }

  onState(listener) {
    this.emitter.on('state', listener)
    return () => this.emitter.off('state', listener)
  }

  emitFrame(session, frame, meta) {
    this.emitter.emit('frame', session, frame, meta)
    this.hub.broadcastFrame(session.store.seq, frame, meta)
  }

  /** 分屏的 IM 帧走 JSON（base64），避免和主画面二进制通道抢同一个 seq。 */
  emitImFrame(session, frame, meta) {
    const payload = {
      op: 'im-frame',
      storeId: session.store.id,
      seq: session.store.seq,
      data: frame.toString('base64'),
      width: meta.width,
      height: meta.height,
      at: meta.at,
    }
    for (const peer of this.hub.clients) {
      try {
        peer.sendJson(payload)
      } catch {}
    }
  }

  emitState(session) {
    const state = session.publicState()
    this.emitter.emit('state', state)
    this.hub.broadcastState(state)
  }

  emitInventory() {
    const stores = this.listStores()
    const physicalStores = this.listPhysicalStores()
    const platformIdPages = this.listPlatformIdPages()
    const latestCollections = this.listLatestCollections()
    for (const peer of this.hub.clients) peer.sendJson({ op: 'inventory', stores, physicalStores, platformIdPages, latestCollections })
  }

  sendInventory(peer) {
    try {
      peer.sendJson({ op: 'inventory', stores: this.listStores(), physicalStores: this.listPhysicalStores(), platformIdPages: this.listPlatformIdPages(), latestCollections: this.listLatestCollections() })
      // 新连入的客户端立即收到每个店铺最近一帧，避免「页面静止时重开大屏一片空白」。
      for (const session of this.sessions.values()) {
        if (session.state === 'running' && session.lastFrame) {
          peer.pushFrame(session.store.seq, session.lastFrame, session.lastMeta)
        }
        if (session.layout === 'split' && session.lastImFrame) {
          peer.sendJson({
            op: 'im-frame',
            storeId: session.store.id,
            seq: session.store.seq,
            data: session.lastImFrame.toString('base64'),
            width: session.lastImMeta.width,
            height: session.lastImMeta.height,
            at: session.lastImMeta.at,
          })
        }
      }
    } catch {}
  }

  // ---- ERP MCP bridge（Phase 0：只读 discovery） --------------------------

  tenantSecretId(tenantId, kind) {
    const id = sanitizeCredentialId(tenantId || 'default')
    if (kind === 'admin-user') return id === 'default' ? 'erp-admin-user' : 'erp-admin-user-' + id
    if (kind === 'admin-password') return id === 'default' ? 'erp-admin-password' : 'erp-admin-password-' + id
    if (id === 'default') return kind === 'key' ? 'erp-mcp' : 'erp-agent-token'
    return kind === 'key' ? 'erp-mcp-' + id : 'erp-agent-token-' + id
  }

  async loadErpTenants() {
    let stored = null
    try {
      stored = JSON.parse(await fsp.readFile(this.erpTenantsFile, 'utf8'))
    } catch {}
    if (!stored || typeof stored !== 'object' || !stored.tenants) {
      const legacy = await this.loadErpConfigLegacy()
      const tenant = {
        id: 'default', name: legacy.name || '默认租户', endpoint: legacy.endpoint,
        enabled: legacy.enabled, mode: legacy.mode, agentId: legacy.agentId,
        createdAt: now(), updatedAt: legacy.updatedAt || now(),
      }
      const migrated = { version: 1, defaultTenantId: 'default', tenants: { default: tenant }, migratedFromLegacy: true }
      await this.saveErpTenants(migrated)
      return migrated
    }
    const tenants = {}
    for (const [id, value] of Object.entries(stored.tenants || {})) {
      if (!id || !value) continue
      tenants[id] = {
        id,
        name: typeof value.name === 'string' && value.name ? value.name : id,
        endpoint: typeof value.endpoint === 'string' ? value.endpoint : DEFAULT_ERP_ENDPOINT,
        enabled: value.enabled === true,
        mode: value.mode === 'read_write' ? 'read_write' : 'read_only',
        agentId: typeof value.agentId === 'string' ? value.agentId : '',
        createdAt: Number(value.createdAt) || now(),
        updatedAt: Number(value.updatedAt) || 0,
      }
    }
    if (Object.keys(tenants).length === 0) {
      tenants.default = { id: 'default', name: '默认租户', endpoint: DEFAULT_ERP_ENDPOINT, enabled: false, mode: 'read_only', agentId: '', createdAt: now(), updatedAt: now() }
    }
    const defaultTenantId = tenants[stored.defaultTenantId] ? stored.defaultTenantId : Object.keys(tenants)[0]
    return { version: 1, defaultTenantId, tenants }
  }

  async saveErpTenants(registry) {
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.erpTenantsFile, JSON.stringify(registry, null, 2), { encoding: 'utf8', mode: 0o600 })
    return registry
  }

  async loadErpConfigLegacy() {
    let stored = {}
    try {
      stored = JSON.parse(await fsp.readFile(this.erpConfigFile, 'utf8'))
    } catch {}
    return {
      endpoint: typeof stored.endpoint === 'string' && stored.endpoint !== '' ? stored.endpoint : DEFAULT_ERP_ENDPOINT,
      enabled: stored.enabled === true,
      mode: stored.mode === 'read_write' ? 'read_write' : 'read_only',
      agentId: typeof stored.agentId === 'string' ? stored.agentId : '',
      name: typeof stored.name === 'string' ? stored.name : '',
      updatedAt: Number(stored.updatedAt) || 0,
    }
  }


  async loadErpConfig(tenantId = '') {
    const registry = await this.loadErpTenants()
    const id = tenantId && registry.tenants[tenantId] ? tenantId : registry.defaultTenantId
    const tenant = registry.tenants[id] || registry.tenants[registry.defaultTenantId]
    return {
      tenantId: tenant.id,
      name: tenant.name,
      endpoint: tenant.endpoint,
      enabled: tenant.enabled,
      mode: tenant.mode,
      agentId: tenant.agentId,
      updatedAt: tenant.updatedAt,
    }
  }

  async listErpTenants() {
    const registry = await this.loadErpTenants()
    const tenants = []
    for (const tenant of Object.values(registry.tenants)) {
      let key = ''
      let token = ''
      try {
        key = await this.readSecret(this.tenantSecretId(tenant.id, 'key'))
        token = await this.readSecret(this.tenantSecretId(tenant.id, 'token'))
      } catch {}
      const admin = await this.getTenantAdmin(tenant.id)
      tenants.push({ ...tenant, keyConfigured: key !== '', agentConfigured: token !== '' && tenant.agentId !== '', adminConfigured: admin.configured })
    }
    return { defaultTenantId: registry.defaultTenantId, tenants }
  }

  async saveErpConfig(patch = {}, tenantId = '') {
    const registry = await this.loadErpTenants()
    const id = tenantId && registry.tenants[tenantId] ? tenantId : registry.defaultTenantId
    const current = registry.tenants[id]
    const endpoint = typeof patch.endpoint === 'string' && patch.endpoint.trim() !== '' ? patch.endpoint.trim() : current.endpoint
    let parsed
    try {
      parsed = new URL(endpoint)
    } catch {
      throw new UserError('ERP MCP 地址不是合法 URL')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new UserError('ERP MCP 地址必须是 http(s) URL')
    const keyId = this.tenantSecretId(id, 'key')
    const tokenId = this.tenantSecretId(id, 'token')
    if (patch.clearKey === true) await this.deleteSecret(keyId)
    if (typeof patch.key === 'string' && patch.key.trim() !== '') await this.writeSecret(keyId, patch.key.trim())
    if (patch.clearAgentToken === true) await this.deleteSecret(tokenId)
    if (typeof patch.agentToken === 'string' && patch.agentToken.trim() !== '') await this.writeSecret(tokenId, patch.agentToken.trim())
    const next = {
      ...current,
      id,
      name: typeof patch.name === 'string' && patch.name.trim() !== '' ? patch.name.trim() : current.name,
      endpoint: endpoint.replace(/\/+$/, ''),
      enabled: patch.enabled === undefined ? current.enabled : patch.enabled === true,
      mode: patch.mode === 'read_write' ? 'read_write' : patch.mode === 'read_only' ? 'read_only' : current.mode,
      agentId: typeof patch.agentId === 'string' ? patch.agentId.trim() : current.agentId,
      updatedAt: now(),
    }
    registry.tenants[id] = next
    await this.saveErpTenants(registry)
    if (id === registry.defaultTenantId) {
      await fsp.writeFile(this.erpConfigFile, JSON.stringify({ endpoint: next.endpoint, enabled: next.enabled, mode: next.mode, agentId: next.agentId, name: next.name, updatedAt: next.updatedAt }, null, 2), { encoding: 'utf8', mode: 0o600 })
    }
    return { ...next, tenantId: id }
  }

  async createErpTenant(input = {}) {
    const registry = await this.loadErpTenants()
    const id = sanitizeCredentialId(input.id || input.tenantId || input.name)
    if (!id || id === 'default') throw new UserError('租户 id 不能为空且不能覆盖 default')
    if (registry.tenants[id]) throw new UserError('租户已存在')
    const tenant = { id, name: String(input.name || id), endpoint: String(input.endpoint || DEFAULT_ERP_ENDPOINT), enabled: false, mode: 'read_only', agentId: '', createdAt: now(), updatedAt: now() }
    registry.tenants[id] = tenant
    await this.saveErpTenants(registry)
    return tenant
  }

  async setDefaultErpTenant(tenantId) {
    const registry = await this.loadErpTenants()
    if (!registry.tenants[tenantId]) throw new UserError('租户不存在')
    registry.defaultTenantId = tenantId
    await this.saveErpTenants(registry)
    return registry.defaultTenantId
  }

  async deleteErpTenant(tenantId) {
    const registry = await this.loadErpTenants()
    if (tenantId === registry.defaultTenantId) throw new UserError('不能删除默认租户')
    if (!registry.tenants[tenantId]) throw new UserError('租户不存在')
    const bindings = await this.loadBindings()
    if (bindings.bindings.some(item => item.tenantId === tenantId && item.status !== 'disabled')) throw new UserError('租户仍有有效门店绑定，不能删除')
    delete registry.tenants[tenantId]
    await this.saveErpTenants(registry)
    return { deleted: tenantId }
  }

  async setTenantAdmin(tenantId = '', username = '', password = '') {
    const registry = await this.loadErpTenants()
    const id = tenantId && registry.tenants[tenantId] ? tenantId : registry.defaultTenantId
    if (typeof username === 'string' && username.trim() !== '') await this.writeSecret(this.tenantSecretId(id, 'admin-user'), username.trim())
    if (typeof password === 'string' && password !== '') await this.writeSecret(this.tenantSecretId(id, 'admin-password'), password)
    return { tenantId: id, usernameConfigured: true, passwordConfigured: password !== '' }
  }

  async getTenantAdmin(tenantId = '') {
    const registry = await this.loadErpTenants()
    const id = tenantId && registry.tenants[tenantId] ? tenantId : registry.defaultTenantId
    let username = ''
    let password = ''
    try {
      username = await this.readSecret(this.tenantSecretId(id, 'admin-user'))
      password = await this.readSecret(this.tenantSecretId(id, 'admin-password'))
    } catch {}
    return { tenantId: id, username, password, configured: username !== '' && password !== '' }
  }

  async clearTenantAdmin(tenantId = '') {
    const registry = await this.loadErpTenants()
    const id = tenantId && registry.tenants[tenantId] ? tenantId : registry.defaultTenantId
    await this.deleteSecret(this.tenantSecretId(id, 'admin-user'))
    await this.deleteSecret(this.tenantSecretId(id, 'admin-password'))
    return { tenantId: id, cleared: true }
  }

  async testTenantAdmin(tenantId = '') {
    const admin = await this.getTenantAdmin(tenantId)
    if (!admin.configured) throw new UserError('该租户还没有保存管理员账号密码')
    const result = await this.erpAdminLogin(admin.username, admin.password, admin.tenantId)
    return { tenantId: admin.tenantId, ok: true, origin: result.origin }
  }


  async loadErpToolsCache(tenantId = '') {
    try {
      const raw = JSON.parse(await fsp.readFile(this.erpToolsFile, 'utf8'))
      if (!raw || typeof raw !== 'object') return null
      if (tenantId) {
        if (raw.tenantId && raw.tenantId !== tenantId) return null
        if (!raw.tenantId && tenantId !== 'default') return null
      }
      return raw
    } catch {
      return null
    }
  }

  async saveErpToolsCache(status, tenantId = '') {
    const cache = {
      at: now(),
      tenantId,
      endpoint: status.endpoint,
      protocolVersion: status.protocolVersion,
      serverInfo: status.serverInfo,
      capabilities: status.capabilities,
      toolCount: status.toolCount,
      tools: status.tools,
    }
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.erpToolsFile, JSON.stringify(cache, null, 2), { encoding: 'utf8', mode: 0o600 })
    return cache
  }

  async erpStatusView(refresh = false, tenantId = '') {
    const config = await this.loadErpConfig(tenantId)
    let key = ''
    let agentToken = ''
    try {
      key = await this.readSecret(this.tenantSecretId(config.tenantId, 'key'))
      agentToken = await this.readSecret(this.tenantSecretId(config.tenantId, 'token'))
    } catch {}
    const cached = await this.loadErpToolsCache(config.tenantId)
    const base = {
      tenantId: config.tenantId,
      endpoint: config.endpoint,
      enabled: config.enabled,
      mode: config.mode,
      configured: typeof key === 'string' && key.trim() !== '',
      agentConfigured: typeof agentToken === 'string' && agentToken.trim() !== '' && config.agentId !== '',
      agentId: config.agentId || '',
      reachable: false,
      protocolVersion: cached?.protocolVersion ?? null,
      serverInfo: cached?.serverInfo ?? null,
      capabilities: Array.isArray(cached?.capabilities) ? cached.capabilities : [],
      toolCount: Number(cached?.toolCount) || 0,
      tools: Array.isArray(cached?.tools) ? cached.tools : [],
      toolsAt: Number(cached?.at) || 0,
      error: null,
    }
    if (!base.configured) return base
    if (!refresh) return base
    const status = await erpStatus({ endpoint: config.endpoint, key, agentId: config.agentId, agentToken })
    if (status.reachable) await this.saveErpToolsCache(status, config.tenantId)
    return { ...base, ...status, configured: true, enabled: config.enabled, mode: config.mode, toolsAt: status.reachable ? now() : base.toolsAt }
  }

  async erpConnectionConfig(tenantId = '') {
    const config = await this.loadErpConfig(tenantId)
    let key = ''
    let agentToken = ''
    try {
      key = await this.readSecret(this.tenantSecretId(config.tenantId, 'key'))
      agentToken = await this.readSecret(this.tenantSecretId(config.tenantId, 'token'))
    } catch {}
    return { endpoint: config.endpoint, key, agentId: config.agentId, agentToken, enabled: config.enabled, mode: config.mode, tenantId: config.tenantId }
  }

  async erpCapabilitySchema(name) {
    const key = String(name || '').trim()
    const cache = await this.loadErpToolsCache()
    const tool = (cache?.tools || []).find(item => String(item?.name || '') === key)
    if (!tool) return { name: key, found: false, inputSchema: null, outputSchema: null, source: 'mcp-tools-cache' }
    return { name: key, found: true, inputSchema: tool.inputSchema || null, outputSchema: tool.outputSchema || null, description: tool.description || '', source: 'mcp-tools-cache' }
  }

  async bridgeImport(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const orders = Array.isArray(input.orders) ? input.orders : []
    if (!storeId) throw new UserError('缺少 storeId')
    const preflight = await this.bridgePreflight(storeId, orders)
    if (!preflight.ok) return { ok: false, dryRun: input.dryRun !== false, preflight }
    if (input.dryRun !== false) return { ok: true, dryRun: true, preflight }
    const result = await this.erpWriteTool('orders.import.create', {
      storeId: preflight.store.erpStoreId,
      store_id: preflight.store.erpStoreId,
      platform: String(input.platform || 'meituan'),
      bizDate: String(input.bizDate || ''),
      orders: preflight.rows,
      dryRun: false,
    }, preflight.store.tenantId)
    return { ok: result.isError !== true, dryRun: false, preflight, result: result.data }
  }

  async bridgeCostAggregate(input = {}) {
    const from = String(input.from || '').trim()
    const to = String(input.to || '').trim()
    const storeId = String(input.storeId || '').trim()
    const channel = String(input.channel || '').trim().toLowerCase()
    const sku = String(input.sku || '').trim().toLowerCase()
    const full = input.full === true
    const username = String(input.username || '').trim()
    const password = String(input.password || '')
    let snapshot = null
    if (full && input.refresh !== true) snapshot = await this.loadCostCache()
    let admin = null
    if (full && !snapshot) {
      if (!username || !password) throw new UserError('首次全量汇总需要管理员账号和密码；当天快照已存在时可直接读取')
      admin = await this.erpAdminLogin(username, password)
    }
    const readAdminAll = async (pathName) => {
      const rows = []
      let total = 0
      for (let page = 1; page <= 100; page += 1) {
        const res = await fetch(admin.origin + pathName + '?page=' + page + '&pageSize=500', { headers: { authorization: 'Bearer ' + admin.token } })
        if (!res.ok) throw new UserError('ERP 全量读取失败：' + pathName + ' HTTP ' + res.status)
        const json = await res.json()
        const list = Array.isArray(json.data) ? json.data : Array.isArray(json.items) ? json.items : []
        total = Number(json.total) || total
        rows.push(...list)
        if (list.length === 0 || rows.length >= total || list.length < 500) break
      }
      return { rows, total: total || rows.length, sampled: false, sampleSize: rows.length }
    }
    const readMCP = async (name, extra = {}, maxPages = 3, pageSize = 50) => {
      const rows = []
      let total = 0
      for (let page = 1; page <= maxPages; page += 1) {
        const result = await this.erpReadTool(name, { page, pageSize, ...extra })
        const data = result.data || {}
        const list = Array.isArray(data.data) ? data.data : Array.isArray(data.items) ? data.items : Array.isArray(data) ? data : []
        total = Number(data.total) || total
        rows.push(...list)
        if (list.length === 0 || rows.length >= total || list.length < pageSize) break
      }
      return { rows, total: total || rows.length, sampled: rows.length < (total || rows.length), sampleSize: rows.length }
    }
    let profit = null
    try {
      const result = await this.erpReadTool('dashboard.profitAnalysis', from && to ? { from, to } : {})
      profit = result.data || null
    } catch (error) {
      profit = { error: String(error.message || error) }
    }
    const [inventory, purchases, expenses, suppliers] = snapshot ? [
      { rows: snapshot.rows.inventory || [], total: (snapshot.rows.inventory || []).length, sampled: false, sampleSize: (snapshot.rows.inventory || []).length },
      { rows: snapshot.rows.purchases || [], total: (snapshot.rows.purchases || []).length, sampled: false, sampleSize: (snapshot.rows.purchases || []).length },
      { rows: snapshot.rows.expenses || [], total: (snapshot.rows.expenses || []).length, sampled: false, sampleSize: (snapshot.rows.expenses || []).length },
      { rows: snapshot.rows.suppliers || [], total: (snapshot.rows.suppliers || []).length, sampled: false, sampleSize: (snapshot.rows.suppliers || []).length },
    ] : await Promise.all([
      full ? readAdminAll('/api/erp/inventory') : readMCP('inventory.query'),
      full ? readAdminAll('/api/erp/purchases') : readMCP('purchaseOrder.list', {}, 3, 10),
      full ? readAdminAll('/api/finance/expenses') : readMCP('expense.list'),
      full ? readAdminAll('/api/erp/suppliers') : readMCP('supplier.query'),
    ])
    if (full && !snapshot) {
      const normalizeInventory = row => ({ store_id: row.store_id || '', warehouse: row.warehouse || row.store_id || '', category: row.category || '', item_code: row.item_code || '', item_name: row.item_name || '', sku: row.sku || row.item_code || '', available_qty: Number(row.available_qty) || 0, cost: Number(row.cost) || 0, channel_id: row.channel_id || '', channel_name: row.channel_name || '' })
      const normalizePurchase = row => ({ store_id: row.store_id || '', warehouse: row.warehouse || '', supplier_name: row.supplier_name || row.supplier_id || '', total_amount: Number(row.total_amount) || 0, status: row.status || '', order_time: row.order_time || '', item_code: row.item_code || '', sku: row.sku || row.product_sku || '', product_name: row.product_name || '', channel_id: row.channel_id || '', channel_name: row.channel_name || '' })
      const normalizeExpense = row => ({ store_id: row.store_id || '', category: row.category || '', amount: Number(row.amount) || 0, expense_date: row.expense_date || '', title: row.title || '', item_code: row.item_code || '', sku: row.sku || '', channel_id: row.channel_id || '', channel_name: row.channel_name || '' })
      const normalizeSupplier = row => ({ name: row.name || '', code: row.code || '' })
      await this.saveCostCache({
        inventory: inventory.rows.map(normalizeInventory),
        purchases: purchases.rows.map(normalizePurchase),
        expenses: expenses.rows.map(normalizeExpense),
        suppliers: suppliers.rows.map(normalizeSupplier),
      })
    }
    const matchesStore = row => !storeId || String(row.store_id || '') === storeId || String(row.warehouse || '') === storeId
    const matchesChannel = row => !channel || String(row.channel_id || row.channel_name || '').toLowerCase().includes(channel)
    const matchesSku = row => !sku || [row.item_code, row.sku, row.product_sku, row.product_name, row.item_name, row.name].some(value => String(value || '').toLowerCase().includes(sku))
    const supports = {
      inventory: {
        store: inventory.rows.some(row => row.store_id || row.warehouse),
        channel: inventory.rows.some(row => row.channel_id || row.channel_name),
        sku: inventory.rows.some(row => row.item_code || row.sku || row.product_sku || row.item_name),
      },
      purchases: {
        store: purchases.rows.some(row => row.store_id || row.warehouse),
        channel: purchases.rows.some(row => row.channel_id || row.channel_name),
        sku: purchases.rows.some(row => row.item_code || row.sku || row.product_sku || row.product_name),
      },
      expenses: {
        store: expenses.rows.some(row => row.store_id),
        channel: expenses.rows.some(row => row.channel_id || row.channel_name),
        sku: expenses.rows.some(row => row.item_code || row.sku || row.product_sku || row.product_name),
      },
    }
    const filterBy = (rows, kind) => {
      const support = supports[kind]
      return rows.filter(row => {
        if (storeId && support.store && !matchesStore(row)) return false
        if (channel && support.channel && !matchesChannel(row)) return false
        if (sku && support.sku && !matchesSku(row)) return false
        return true
      })
    }
    const inventoryRows = filterBy(inventory.rows, 'inventory')
    const purchaseRows = filterBy(purchases.rows, 'purchases')
    const expenseRows = filterBy(expenses.rows, 'expenses')
    const supplierRows = suppliers.rows.filter(row => matchesSku(row))
    const inventoryValue = inventoryRows.reduce((sum, row) => sum + (Number(row.available_qty) || 0) * (Number(row.cost) || 0), 0)
    const negativeStock = inventoryRows.filter(row => Number(row.available_qty) < 0).length
    const zeroStock = inventoryRows.filter(row => Number(row.available_qty) === 0).length
    const categoryMap = new Map()
    for (const row of inventoryRows) {
      const key = String(row.category || '未分类')
      categoryMap.set(key, (categoryMap.get(key) || 0) + (Number(row.available_qty) || 0) * (Number(row.cost) || 0))
    }
    const purchaseStatus = {}
    for (const row of purchaseRows) {
      const key = String(row.status || 'unknown')
      purchaseStatus[key] = (purchaseStatus[key] || 0) + 1
    }
    const expenseCategory = {}
    for (const row of expenseRows) {
      const key = String(row.category || '未分类')
      expenseCategory[key] = expenseCategory[key] || { count: 0, amount: 0 }
      expenseCategory[key].count += 1
      expenseCategory[key].amount += Number(row.amount) || 0
    }
    let stores = Array.isArray(profit?.store) ? profit.store : []
    let varieties = Array.isArray(profit?.varietyCost) ? profit.varietyCost : []
    if (storeId) stores = stores.filter(row => String(row.storeId || '') === storeId || String(row.name || '').includes(storeId))
    if (sku) varieties = varieties.filter(row => String(row.name || '').toLowerCase().includes(sku))
    let summary = profit?.summary || null
    if (storeId && stores.length === 1) {
      summary = { revenue: stores[0].revenue, cost: stores[0].cost, profit: stores[0].profit, margin: stores[0].margin }
    }
    const filters = { storeId, channel, sku, full, sampling: full ? 'none' : 'mcp', support: supports, unsupported: { channel: ['inventory', 'purchases', 'expenses', 'profit'].filter(kind => !supports[kind]?.channel), sku: ['purchases', 'expenses'].filter(kind => !supports[kind]?.sku) } }
    const cacheInfo = full ? { hit: Boolean(snapshot), date: snapshot?.date || new Date().toISOString().slice(0, 10), at: snapshot?.at || now() } : null
    return {
      at: now(),
      from: from || profit?.from || '',
      to: to || profit?.to || '',
      source: snapshot ? 'snapshot' : full ? 'full' : 'sample',
      filters,
      cache: cacheInfo,
      sampled: { inventory: inventory.sampled, purchases: purchases.sampled, expenses: expenses.sampled, suppliers: suppliers.sampled },
      profit: profit ? {
        summary,
        stores: stores.slice(0, 50),
        varieties: varieties.slice(0, 20),
        dateBasis: profit.dateBasis || '',
        revenueSource: profit.revenueSource || '',
        costSource: profit.costSource || '',
        error: profit.error || '',
      } : null,
      inventory: {
        total: inventory.total,
        sampleSize: inventoryRows.length,
        value: Number(inventoryValue.toFixed(2)),
        negativeStock,
        zeroStock,
        categories: [...categoryMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, value]) => ({ name, value: Number(value.toFixed(2)) })),
      },
      purchases: {
        total: purchases.total,
        sampleSize: purchaseRows.length,
        amount: Number(purchaseRows.reduce((sum, row) => sum + (Number(row.total_amount) || 0), 0).toFixed(2)),
        status: purchaseStatus,
      },
      expenses: {
        total: expenses.total,
        sampleSize: expenseRows.length,
        amount: Number(expenseRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0).toFixed(2)),
        categories: Object.entries(expenseCategory).sort((a, b) => b[1].amount - a[1].amount).slice(0, 12).map(([name, value]) => ({ name, count: value.count, amount: Number(value.amount.toFixed(2)) })),
      },
      suppliers: { total: suppliers.total, sampleSize: supplierRows.length },
    }
  }

  async migrateDataDir(input = {}) {
    const targetDir = String(input.targetDir || '').trim()
    if (!targetDir) throw new UserError('缺少目标目录 targetDir')
    const source = path.resolve(this.dataDir)
    const target = path.resolve(targetDir.replace(/^~(?=$|[\\/])/, os.homedir()))
    if (source === target) throw new UserError('目标目录不能与当前数据目录相同')
    if (target.startsWith(source + path.sep)) throw new UserError('目标目录不能位于当前数据目录内部')
    if ([...this.syncJobs.values()].some(job => job.status === 'running' || job.status === 'queued')) throw new UserError('有同步/对账任务在运行，不能迁移')
    if ([...this.batchTasks.values()].some(batch => batch.status === 'running' || batch.status === 'queued')) throw new UserError('有批处理任务在运行，不能迁移')
    await fsp.mkdir(target, { recursive: true })
    const files = ['stores.json', 'platform-orders.db', 'platform-orders.db-wal', 'platform-orders.db-shm', 'product.db', 'product.db-wal', 'product.db-shm', 'bridge-jobs.json', 'bridge-batches.json', 'bridge-schedule.json', 'bridge-cost-cache.json', 'erp-config.json', 'erp-tenants.json', 'erp-tools.json', 'erp-mcp-tools.json', 'erp-capabilities.json', 'erp-bridge.json', 'erp-bindings.json', 'secrets.json', 'product-aliases.json', 'export-templates.json']
    const dirs = ['bridge-reports', 'products', 'traffic']
    if (input.includeProfiles === true) dirs.push('profiles')
    const copied = []
    const skipped = []
    for (const name of files) {
      const from = path.join(source, name)
      const to = path.join(target, name)
      try {
        await fsp.access(from)
        await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL)
        copied.push(name)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        skipped.push({ name, reason: error?.code === 'EEXIST' ? '目标已存在' : String(error.message || error) })
      }
    }
    for (const name of dirs) {
      const from = path.join(source, name)
      const to = path.join(target, name)
      try {
        await fsp.access(from)
        if (fs.existsSync(to)) { skipped.push({ name, reason: '目标已存在' }); continue }
        await fsp.cp(from, to, { recursive: true, force: false, errorOnExist: true })
        copied.push(name + '/')
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        skipped.push({ name, reason: String(error.message || error) })
      }
    }
    const profileDir = process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
    const bootstrapPath = path.join(profileDir, 'merchant-wall-bootstrap.json')
    if (input.writeBootstrap !== false) {
      await fsp.mkdir(profileDir, { recursive: true })
      await fsp.writeFile(bootstrapPath, JSON.stringify({ dataDir: target, updatedAt: now() }, null, 2), { encoding: 'utf8', mode: 0o600 })
    }
    return { source, target, copied, skipped, bootstrapPath, restartRequired: input.writeBootstrap !== false }
  }

  async configSummary() {
    const erp = await this.loadErpConfig().catch(() => ({}))
    const browser = this.browserInfo()
    const tenants = await this.loadErpTenants().catch(() => ({ defaultTenantId: '', tenants: {} }))
    return {
      hostOrigin: this.hostOrigin || process.env.DSH_WEB_URL || process.env.MERCHANT_WALL_HOST || '',
      dataDir: this.dataDir,
      browser: { ok: browser.ok, path: browser.path },
      erp: { endpoint: erp.endpoint || '', configured: Boolean(erp.endpoint), mode: erp.mode || '', tenantId: erp.tenantId || '' },
      tenants: { defaultTenantId: tenants.defaultTenantId, count: Object.keys(tenants.tenants || {}).length },
      environment: {
        DSH_HOME: process.env.DSH_HOME || '',
        DSH_PROFILE: process.env.DSH_PROFILE || '',
        DSH_WEB_URL: process.env.DSH_WEB_URL || '',
        MERCHANT_WALL_HOST: process.env.MERCHANT_WALL_HOST || '',
        MERCHANT_WALL_DATA_DIR: process.env.MERCHANT_WALL_DATA_DIR || '',
      },
    }
  }

  async erpAdminLogin(username, password, tenantId = '') {
    const config = await this.loadErpConfig(tenantId)
    const origin = new URL(config.endpoint).origin
    const res = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password, rememberMe: true }) })
    const json = await res.json().catch(() => ({}))
    if (!json.token) throw new UserError(json.message || json.error || 'ERP 管理员登录失败')
    return { origin, token: json.token }
  }

  async erpSalesIngestPreview(input = {}) {
    const tenantId = String(input.tenantId || '')
    const admin = await this.getTenantAdmin(tenantId)
    if (!admin.configured) throw new UserError('ERP 管理员凭据未配置')
    const config = await this.loadErpConfig(tenantId)
    const session = await this.erpAdminLogin(admin.username, admin.password, config.tenantId)
    const body = {
      channel: String(input.channel || '').trim(),
      storeId: String(input.storeId || '').trim(),
      bizDate: String(input.bizDate || '').trim(),
      dryRun: true,
      orders: Array.isArray(input.orders) ? input.orders : [],
    }
    if (!body.channel || !body.storeId || !body.bizDate || body.orders.length === 0) throw new UserError('channel、storeId、bizDate、orders 必填')
    const response = await fetch(session.origin + '/api/erp/sales-ingest/preview', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok || json?.success === false) throw new UserError(json?.message || json?.error || 'ERP 预览失败：HTTP ' + response.status)
    return { dryRun: true, status: response.status, result: json?.data || json }
  }

  async erpSalesIngestApply(input = {}) {
    if (input.confirm !== true) throw new UserError('导入 ERP 必须显式 confirm=true')
    const tenantId = String(input.tenantId || '')
    const admin = await this.getTenantAdmin(tenantId)
    if (!admin.configured) throw new UserError('ERP 管理员凭据未配置')
    const config = await this.loadErpConfig(tenantId)
    const session = await this.erpAdminLogin(admin.username, admin.password, config.tenantId)
    const body = {
      channel: String(input.channel || '').trim(),
      storeId: String(input.storeId || '').trim(),
      bizDate: String(input.bizDate || '').trim(),
      dryRun: false,
      orders: Array.isArray(input.orders) ? input.orders : [],
    }
    if (!body.channel || !body.storeId || !body.bizDate || body.orders.length === 0) throw new UserError('channel、storeId、bizDate、orders 必填')
    const response = await fetch(session.origin + '/api/erp/sales-ingest/import', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok || json?.success === false) throw new UserError(json?.message || json?.error || 'ERP 导入失败：HTTP ' + response.status)
    return { status: response.status, result: json?.data || json }
  }

  async erpSalesIngestRevokePreview(batchId, input = {}) {
    const tenantId = String(input.tenantId || '')
    const admin = await this.getTenantAdmin(tenantId)
    if (!admin.configured) throw new UserError('ERP 管理员凭据未配置')
    const config = await this.loadErpConfig(tenantId)
    const session = await this.erpAdminLogin(admin.username, admin.password, config.tenantId)
    const response = await fetch(session.origin + '/api/erp/orders/batches/' + encodeURIComponent(batchId) + '/revoke-preview', { headers: { authorization: 'Bearer ' + session.token } })
    const json = await response.json().catch(() => ({}))
    if (!response.ok) throw new UserError(json?.message || 'ERP 撤销预览失败')
    return { status: response.status, result: json?.data || json }
  }

  async erpSalesIngestRevoke(batchId, input = {}) {
    if (input.confirm !== true) throw new UserError('撤销 ERP 批次必须显式 confirm=true')
    const tenantId = String(input.tenantId || '')
    const admin = await this.getTenantAdmin(tenantId)
    if (!admin.configured) throw new UserError('ERP 管理员凭据未配置')
    const config = await this.loadErpConfig(tenantId)
    const session = await this.erpAdminLogin(admin.username, admin.password, config.tenantId)
    const response = await fetch(session.origin + '/api/erp/orders/batches/' + encodeURIComponent(batchId) + '/revoke', {
      method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }, body: '{}',
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok) throw new UserError(json?.message || 'ERP 批次撤销失败')
    return { status: response.status, result: json?.data || json }
  }

  async rotateErpAgent(input = {}) {
    const username = String(input.username || '').trim()
    const password = String(input.password || '')
    const tenantId = String(input.tenantId || '')
    const config = await this.loadErpConfig(tenantId)
    const agentCode = String(input.agentCode || '').trim() || config.agentId
    if (!username || !password) throw new UserError('需要管理员账号和密码')
    if (!agentCode) throw new UserError('缺少 AI Agent code')
    const admin = await this.erpAdminLogin(username, password, config.tenantId)
    const res = await fetch(admin.origin + '/api/ai/agents/' + encodeURIComponent(agentCode) + '/rotate', { method: 'POST', headers: { authorization: 'Bearer ' + admin.token, 'content-type': 'application/json' }, body: '{}' })
    const json = await res.json().catch(() => ({}))
    if (!json.token) throw new UserError(json.message || json.error || '轮换 Agent 令牌失败')
    await this.writeSecret(this.tenantSecretId(config.tenantId, 'token'), json.token)
    return { agentId: agentCode, tenantId: config.tenantId, rotated: true }
  }

  async revokeErpAgent(input = {}) {
    const username = String(input.username || '').trim()
    const password = String(input.password || '')
    const tenantId = String(input.tenantId || '')
    const config = await this.loadErpConfig(tenantId)
    const agentCode = String(input.agentCode || '').trim() || config.agentId
    if (!username || !password) throw new UserError('需要管理员账号和密码')
    if (!agentCode) throw new UserError('缺少 AI Agent code')
    const admin = await this.erpAdminLogin(username, password, config.tenantId)
    const res = await fetch(admin.origin + '/api/ai/agents/' + encodeURIComponent(agentCode) + '/revoke', { method: 'POST', headers: { authorization: 'Bearer ' + admin.token, 'content-type': 'application/json' }, body: '{}' })
    if (!res.ok) throw new UserError('吊销 Agent 失败：HTTP ' + res.status)
    await this.deleteSecret(this.tenantSecretId(config.tenantId, 'token'))
    await this.saveErpConfig({ mode: 'read_only' }, config.tenantId)
    return { agentId: agentCode, tenantId: config.tenantId, revoked: true }
  }

  async issueErpKey(input = {}) {
    const username = String(input.username || '').trim()
    const password = String(input.password || '')
    const tenantId = String(input.tenantId || '')
    if (!username || !password) throw new UserError('需要管理员账号和密码')
    const config = await this.loadErpConfig(tenantId)
    const admin = await this.erpAdminLogin(username, password, config.tenantId)
    const name = String(input.name || 'dsh-bridge').trim() || 'dsh-bridge'
    const res = await fetch(admin.origin + '/api/ai/credentials', { method: 'POST', headers: { authorization: 'Bearer ' + admin.token, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'mcp_gate_key', name }) })
    const json = await res.json().catch(() => ({}))
    if (!json.credential) throw new UserError(json.message || json.error || '签发 MCP Key 失败')
    await this.writeSecret(this.tenantSecretId(config.tenantId, 'key'), json.credential)
    return { id: json.id || '', name: json.name || name, tenantId: config.tenantId, issued: true }
  }

  async startReconcileJob(input = {}) {
    const from = String(input.from || '').trim()
    const to = String(input.to || '').trim()
    const storeId = String(input.storeId || '').trim()
    const username = String(input.username || '').trim()
    const password = String(input.password || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new UserError('from/to 必须是 YYYY-MM-DD')
    const active = [...this.syncJobs.values()].find(job => (job.kind === 'reconcile') && (job.status === 'running' || job.status === 'queued'))
    if (active) throw new UserError('已有对账任务在执行：' + active.id)
    const binding = storeId ? await this.activeBinding(storeId, from) : null
    const tenantId = String(input.tenantId || binding?.tenantId || '')
    const config = await this.loadErpConfig(tenantId)
    const storedAdmin = (!username || !password) ? await this.getTenantAdmin(config.tenantId) : null
    const adminUsername = username || storedAdmin?.username || ''
    const adminPassword = password || storedAdmin?.password || ''
    if (!adminUsername || !adminPassword) throw new UserError('该租户没有管理员凭据，请先保存租户管理员账号密码')
    const id = 'recon-' + Date.now() + '-' + (++this.syncJobSeq)
    const script = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'tools', 'check-platform-vs-erp.mjs')
    const { spawn } = await import('node:child_process')
    const child = spawn(process.execPath, [script, '--from', from, '--to', to, '--db', path.join(this.dataDir, 'platform-orders.db'), ...(storeId ? ['--store', storeId] : []), '--json'], {
      cwd: path.dirname(path.dirname(script)), windowsHide: true,
      env: { ...process.env, ERP_BASE: config.endpoint.replace(/\/mcp\/?$/, ''), ERP_USER: adminUsername, ERP_PASSWORD: adminPassword },
    })
    const job = { id, kind: 'reconcile', status: 'running', from, to, tenantId: config.tenantId, stores: storeId ? [storeId] : [], chunk: '', cooldown: 0, pageSize: 0, createdAt: now(), startedAt: now(), finishedAt: 0, pid: child.pid, error: '', log: [] }
    this.syncJobs.set(id, job)
    this.persistSyncJobs().catch(() => {})
    const append = text => {
      for (const line of String(text).split(/\r?\n/)) {
        if (!line.trim()) continue
        job.log.push({ at: now(), line: line.slice(0, 500) })
      }
      if (job.log.length > 600) job.log = job.log.slice(-600)
    }
    job.output = ''
    child.stdout.on('data', data => {
      append(data)
      job.output += String(data)
      if (job.output.length > 400000) job.output = job.output.slice(-400000)
    })
    child.stderr.on('data', append)
    child.on('error', error => { job.status = 'failed'; job.error = String(error.message || error); job.finishedAt = now() })
    child.on('exit', code => {
      job.finishedAt = now()
      job.exitCode = code
      if (job.status !== 'cancelled') job.status = code === 0 ? 'done' : 'failed'
      try {
        const start = job.output.indexOf('{')
        const end = job.output.lastIndexOf('}')
        if (start >= 0 && end > start) job.result = JSON.parse(job.output.slice(start, end + 1))
      } catch {}
      this.saveReconcileReport(job).then(() => this.persistSyncJobs()).catch(() => {})
    })
    job.cancel = () => { job.status = 'cancelled'; job.finishedAt = now(); try { child.kill() } catch {} }
    return this.syncJobView(job)
  }


  async loadErpCapabilities() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.erpCapabilitiesFile, 'utf8'))
      return raw && typeof raw === 'object' ? raw : null
    } catch {
      return null
    }
  }

  async refreshErpCapabilities() {
    const config = await this.erpConnectionConfig()
    if (!config.key) throw new UserError('请先填写 ERP MCP Key')
    const all = []
    let page = 1
    for (; page <= 20; page += 1) {
      const result = await this.erpReadTool('ai.capability.list', { page, pageSize: 50 })
      const data = result.data || {}
      const items = Array.isArray(data.items) ? data.items : Array.isArray(data.content) ? data.content : Array.isArray(data) ? data : []
      if (items.length === 0) break
      all.push(...items)
      if (items.length < 50 || data.hasMore === false) break
    }
    const cache = {
      at: now(),
      total: all.length,
      capabilities: all.map(item => ({
        tool: String(item.tool || ''),
        method: String(item.method || ''),
        endpoint: String(item.endpoint || ''),
        idempotent: item.idempotent === true,
        destructive: item.destructive === true,
        riskLevel: String(item.riskLevel || ''),
        requiredPermission: String(item.requiredPermission || ''),
        note: String(item.note || ''),
      })),
    }
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.erpCapabilitiesFile, JSON.stringify(cache, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { at: cache.at, total: cache.total, sample: cache.capabilities.slice(0, 5) }
  }

  async erpCapabilityView() {
    const cache = await this.loadErpCapabilities()
    if (!cache) return { at: 0, total: 0, capabilities: [] }
    return cache
  }

  async loadCostCache() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.bridgeCostCacheFile, 'utf8'))
      const today = new Date().toISOString().slice(0, 10)
      if (raw?.date !== today || !raw.rows) return null
      return raw
    } catch {
      return null
    }
  }

  async saveCostCache(rows) {
    const payload = { date: new Date().toISOString().slice(0, 10), at: now(), rows }
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.bridgeCostCacheFile, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 })
    return payload
  }

  batchView(batch) {
    const rows = Array.isArray(batch.stores) ? batch.stores : []
    const failed = rows.filter(row => row.status === 'failed' || row.status === 'partial').length
    const done = rows.filter(row => row.status === 'done').length
    return { id: batch.id, type: batch.type, status: batch.status, from: batch.from, to: batch.to, stores: rows, done, failed, total: rows.length, createdAt: batch.createdAt, startedAt: batch.startedAt, finishedAt: batch.finishedAt, error: batch.error || '', currentJobId: batch.currentJobId || '', summary: this.batchSummary(batch) }
  }

  batchSummary(batch) {
    const typeLabel = batch.type === 'login' ? '登录检查' : batch.type === 'reconcile' ? '对账' : '同步订单'
    const total = Array.isArray(batch.stores) ? batch.stores.length : 0
    const done = (batch.stores || []).filter(row => row.status === 'done').length
    const failed = (batch.stores || []).filter(row => row.status === 'failed' || row.status === 'partial')
    const running = (batch.stores || []).filter(row => row.status === 'running' || row.status === 'pending').length
    const parts = ['本次对 ' + total + ' 家门店执行' + typeLabel + '：成功 ' + done + ' 家']
    if (failed.length > 0) parts.push('失败 ' + failed.length + ' 家')
    if (running > 0) parts.push('进行中 ' + running + ' 家')
    if (failed.length > 0) {
      parts.push('失败门店：' + failed.map(row => row.name + '（' + (row.detail || '未知原因') + '）').join('；'))
      const retryable = failed.filter(row => this.isRetryableRow(row))
      if (retryable.length > 0) parts.push('可重试：' + retryable.map(row => row.name).join('、'))
    }
    if (batch.status === 'done') parts.push('批次已完成')
    else if (batch.status === 'partial') parts.push('批次部分完成')
    else if (batch.status === 'failed') parts.push('批次失败')
    else if (batch.status === 'cancelled') parts.push('批次已取消')
    else parts.push('批次执行中')
    return parts.join('。') + '。'
  }

  extractErpErrorCode(text) {
    const value = String(text || '')
    const numeric = value.match(/"code"\s*:\s*(\d+)/)
    const named = value.match(/"codeName"\s*:\s*"([A-Z_]+)"/)
    if (!numeric && !named) return null
    return { code: numeric ? Number(numeric[1]) : null, codeName: named ? named[1] : '' }
  }

  classifyBatchError(detail, fallback = 'UNKNOWN') {
    const text = String(detail || '')
    const erp = this.extractErpErrorCode(text)
    if (erp?.codeName) {
      if (/RATE_LIMITED/.test(erp.codeName)) return 'RATE_LIMITED'
      if (/BODY_UNREADABLE/.test(erp.codeName)) return 'BAD_REQUEST'
      if (/AUTH|UNAUTHORIZED|FORBIDDEN/.test(erp.codeName)) return 'CREDENTIALS_REQUIRED'
      if (/TIMEOUT/.test(erp.codeName)) return 'TIMEOUT'
      if (/NOT_FOUND/.test(erp.codeName)) return 'NOT_FOUND'
    }
    if (erp?.code === 1301 || erp?.code === 429) return 'RATE_LIMITED'
    if (erp?.code === 1003) return 'BAD_REQUEST'
    if (erp?.code === 401 || erp?.code === 403) return 'CREDENTIALS_REQUIRED'
    if (/未运行/.test(text)) return 'STORE_NOT_RUNNING'
    if (/需要登录/.test(text)) return 'LOGIN_REQUIRED'
    if (/限流|频繁/.test(text)) return 'RATE_LIMITED'
    if (/超时|timeout/i.test(text)) return 'TIMEOUT'
    if (/任务丢失/.test(text)) return 'JOB_LOST'
    if (/进程退出|中断|exit/i.test(text)) return 'PROCESS_EXIT'
    if (/映射|SKU|商品/.test(text)) return 'MAPPING_MISSING'
    if (/密码|认证|凭据/.test(text)) return 'CREDENTIALS_REQUIRED'
    if (/网络|连接|ECONN|fetch/i.test(text)) return 'NETWORK_ERROR'
    return fallback
  }

  errorCodeCatalog() {
    return {
      local: ['STORE_NOT_RUNNING', 'LOGIN_REQUIRED', 'RATE_LIMITED', 'TIMEOUT', 'JOB_LOST', 'PROCESS_EXIT', 'MAPPING_MISSING', 'CREDENTIALS_REQUIRED', 'NETWORK_ERROR', 'SYNC_FAILED', 'RECONCILE_FAILED', 'LOGIN_UNKNOWN', 'UNKNOWN'],
      erp: [
        { code: 1301, codeName: 'RATE_LIMITED', mapped: 'RATE_LIMITED' },
        { code: 429, codeName: 'RATE_LIMITED', mapped: 'RATE_LIMITED' },
        { code: 1003, codeName: 'BODY_UNREADABLE', mapped: 'BAD_REQUEST' },
        { code: 401, codeName: 'AUTH_REQUIRED', mapped: 'CREDENTIALS_REQUIRED' },
        { code: 403, codeName: 'FORBIDDEN', mapped: 'CREDENTIALS_REQUIRED' },
      ],
    }
  }

  isRetryableRow(row) {
    if (row.status === 'partial') return true
    if (row.status !== 'failed') return false
    const code = row.code || this.classifyBatchError(row.detail)
    if (['STORE_NOT_RUNNING', 'LOGIN_REQUIRED', 'MAPPING_MISSING', 'CREDENTIALS_REQUIRED'].includes(code)) return false
    if (['RATE_LIMITED', 'TIMEOUT', 'JOB_LOST', 'PROCESS_EXIT', 'NETWORK_ERROR', 'SYNC_FAILED', 'RECONCILE_FAILED', 'UNKNOWN'].includes(code)) return true
    const detail = String(row.detail || '')
    return /超时|timeout|限流|RATE|任务丢失|进程退出|中断|同步失败|网络|连接/i.test(detail) || detail === ''
  }

  async autoRetryBatch(id, credentials = {}) {
    const batch = this.batchTasks.get(id)
    if (!batch) throw new UserError('批处理任务不存在')
    const retryable = batch.stores.filter(row => this.isRetryableRow(row))
    if (retryable.length === 0) return { retried: false, reason: '没有可自动重试的门店', retryable: [], blocked: batch.stores.filter(row => row.status === 'failed' || row.status === 'partial') }
    if (batch.type === 'reconcile' && !credentials.password) {
      return { retried: false, reason: '对账重试需要管理员密码', retryable }
    }
    const next = await this.startBatch({ type: batch.type, stores: retryable.map(row => row.id), from: batch.from, to: batch.to, username: credentials.username, password: credentials.password })
    return { retried: true, batch: next, retryable }
  }

  diagnoseBatch(id) {
    const batch = this.batchTasks.get(id)
    if (!batch) throw new UserError('批处理任务不存在')
    const rows = (batch.stores || []).map(row => {
      const code = row.code || this.classifyBatchError(row.detail)
      let action = 'none'
      let reason = ''
      if (row.status === 'done') { action = 'none'; reason = '正常' }
      else if (row.status === 'running' || row.status === 'pending') { action = 'wait'; reason = '仍在执行' }
      else if (row.status === 'cancelled') { action = 'none'; reason = '已取消' }
      else if (code === 'STORE_NOT_RUNNING') { action = 'start_then_retry'; reason = '门店浏览器未运行' }
      else if (code === 'LOGIN_REQUIRED') { action = 'human_login'; reason = '需要人工登录' }
      else if (code === 'CREDENTIALS_REQUIRED') { action = 'provide_credentials'; reason = '需要重新提供管理员凭据' }
      else if (['RATE_LIMITED', 'TIMEOUT', 'JOB_LOST', 'PROCESS_EXIT', 'NETWORK_ERROR', 'SYNC_FAILED', 'RECONCILE_FAILED'].includes(code)) { action = 'auto_retry'; reason = '瞬时/可重试失败' }
      else if (code === 'MAPPING_MISSING') { action = 'fix_mapping'; reason = '商品/门店映射不完整' }
      else if (row.status === 'partial') { action = 'auto_retry'; reason = '部分月份失败，可重试' }
      else { action = 'inspect'; reason = row.detail || '需要人工检查' }
      return { ...row, code, action, reason, autoRetryable: action === 'auto_retry' }
    })
    const counts = {}
    for (const row of rows) counts[row.action] = (counts[row.action] || 0) + 1
    return { id: batch.id, type: batch.type, status: batch.status, summary: this.batchSummary(batch), rows, counts }
  }

  async healthReport() {
    const stores = this.listStores()
    const storeHealth = []
    for (const store of stores) {
      let login = 'unknown'
      if (store.state === 'running') {
        try {
          const session = this.sessionFor(store.id)
          const state = await Promise.race([
            session.inspectLogin(session.activeTarget),
            new Promise(resolve => setTimeout(() => resolve({ status: 'unknown', error: 'timeout' }), 2000)),
          ])
          login = state.status || 'unknown'
        } catch { login = 'unknown' }
      }
      storeHealth.push({ id: store.id, name: store.name, platform: store.platformLabel || store.platform, state: store.state, login, platformStoreId: store.platformStoreId || '' })
    }
    const batches = [...this.batchTasks.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 10).map(batch => {
      const view = this.batchView(batch)
      return { id: view.id, type: view.type, status: view.status, from: view.from, to: view.to, done: view.done, failed: view.failed, total: view.total, summary: view.summary }
    })
    const recentFailures = batches.filter(batch => batch.status === 'failed' || batch.status === 'partial')
    const retryable = []
    for (const batch of recentFailures) {
      const diagnosis = this.diagnoseBatch(batch.id)
      for (const row of diagnosis.rows) if (row.autoRetryable) retryable.push({ batchId: batch.id, store: row.name, action: row.action, reason: row.reason })
    }
    const recommendations = []
    const stopped = storeHealth.filter(store => store.state !== 'running')
    if (stopped.length > 0) recommendations.push({ action: 'start_stores', message: stopped.length + ' 家门店未运行，可先启动再检查登录', stores: stopped.map(store => store.name) })
    const loginRequired = storeHealth.filter(store => store.login === 'login_required')
    if (loginRequired.length > 0) recommendations.push({ action: 'human_login', message: loginRequired.length + ' 家门店需要人工登录', stores: loginRequired.map(store => store.name) })
    if (retryable.length > 0) recommendations.push({ action: 'auto_retry', message: retryable.length + ' 个失败门店可自动重试', items: retryable })
    if (recommendations.length === 0) recommendations.push({ action: 'none', message: '当前没有需要处理的门店任务' })
    return { at: now(), stores: storeHealth, recentBatches: batches, recentFailures, retryable, recommendations }
  }

  async dailyOps(input = {}) {
    const ids = Array.isArray(input.stores) ? input.stores.map(item => String(item)).filter(Boolean) : []
    const stores = ids.map(id => this.findStore(id)).filter(Boolean)
    if (stores.length === 0) throw new UserError('至少选择一家门店')
    const from = String(input.from || new Date(Date.now() - 86400000).toISOString().slice(0, 10))
    const to = String(input.to || new Date(Date.now() - 86400000).toISOString().slice(0, 10))
    const started = []
    if (input.startStores === true) {
      for (const store of stores) {
        try { await this.startStore(store.id) } catch (error) { started.push({ type: 'start', store: store.name, ok: false, error: String(error.message || error) }) }
      }
    }
    try {
      if (input.loginEnabled !== false) {
        const batch = await this.startBatch({ type: 'login', stores: stores.map(store => store.id) })
        started.push({ type: 'login', batchId: batch.id, status: batch.status })
      }
      if (input.syncEnabled !== false) {
        const batch = await this.startBatch({ type: 'sync', stores: stores.map(store => store.id), from, to })
        started.push({ type: 'sync', batchId: batch.id, status: batch.status })
      }
      if (input.reconcileEnabled === true) {
        const batch = await this.startBatch({ type: 'reconcile', stores: stores.map(store => store.id), from, to, username: input.username, password: input.password })
        started.push({ type: 'reconcile', batchId: batch.id, status: batch.status })
      }
    } catch (error) {
      started.push({ type: 'error', error: String(error.message || error) })
    }
    return { ok: started.every(item => item.ok !== false), from, to, started, message: '每日运维批次已排队；用 batch_status 轮询，完成后用 batch_diagnose 或 autoheal。' }
  }

  async persistBatches() {
    const batches = [...this.batchTasks.values()].map(batch => {
      const copy = JSON.parse(JSON.stringify(batch))
      if (copy.config) delete copy.config.password
      delete copy.password
      return copy
    })
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.bridgeBatchFile, JSON.stringify({ at: now(), batches }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async loadBatches() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.bridgeBatchFile, 'utf8'))
      for (const batch of Array.isArray(raw?.batches) ? raw.batches : []) {
        if (!batch?.id) continue
        if (!Array.isArray(batch.stores)) batch.stores = []
        if (batch.status === 'running' || batch.status === 'queued') batch.status = 'running'
        for (const row of batch.stores) {
          if (row.status !== 'running') continue
          const job = row.jobId ? this.syncJobs.get(row.jobId) : null
          if (!job) {
            row.status = 'failed'
            row.detail = 'DSH 重启，任务中断'
          } else if (job.status === 'done') {
            row.status = 'done'
          } else if (job.status === 'partial') {
            row.status = 'partial'
          } else if (job.status === 'failed' || job.status === 'cancelled' || job.status === 'interrupted') {
            row.status = job.status === 'cancelled' ? 'cancelled' : 'failed'
            row.detail = job.error || job.status
          }
        }
        this.batchTasks.set(batch.id, batch)
      }
      await this.persistBatches()
    } catch {}
  }

  async startBatch(input = {}) {
    const type = input.type === 'login' || input.type === 'reconcile' ? input.type : 'sync'
    const ids = Array.isArray(input.stores) ? input.stores.map(item => String(item)).filter(Boolean) : []
    const stores = ids.map(id => this.findStore(id)).filter(Boolean)
    if (stores.length === 0) throw new UserError('至少选择一家门店')
    const from = String(input.from || '').trim()
    const to = String(input.to || '').trim()
    if (type !== 'login' && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))) throw new UserError('from/to 必须是 YYYY-MM-DD')
    const username = String(input.username || '').trim()
    const password = String(input.password || '')
    const id = 'batch-' + Date.now() + '-' + (++this.batchSeq)
    const batch = {
      id, type, status: 'queued', from, to,
      stores: stores.map(store => ({ id: store.id, name: store.name, platform: store.platformLabel || store.platform, status: 'pending', detail: '', jobId: '' })),
      config: { username: username, chunk: 'day', cooldown: 3000, pageSize: 50 },
      password: type === 'reconcile' ? password : '',
      createdAt: now(), startedAt: 0, finishedAt: 0, error: '', currentJobId: '',
    }
    this.batchTasks.set(id, batch)
    await this.persistBatches()
    this.tickBatches().catch(() => {})
    return this.batchView(batch)
  }

  async recoverBatch(id) {
    const batch = this.batchTasks.get(String(id || ''))
    if (!batch) throw new UserError('批处理任务不存在')
    if (batch.status === 'running' || batch.status === 'queued') throw new UserError('任务仍在运行，不能恢复')
    let count = 0
    for (const row of batch.stores || []) {
      if (['failed', 'cancelled', 'pending'].includes(row.status) || /重启|中断/.test(String(row.detail || ''))) {
        row.status = 'pending'
        row.detail = '等待恢复'
        row.jobId = ''
        count += 1
      }
    }
    if (count === 0) throw new UserError('没有可恢复的门店')
    batch.status = 'queued'
    batch.resumedAt = now()
    batch.error = ''
    await this.persistBatches()
    this.tickBatches().catch(() => {})
    return { ok: true, id: batch.id, recovered: count, status: 'queued' }
  }

  async cancelBatch(id) {
    const batch = this.batchTasks.get(id)
    if (!batch) throw new UserError('批处理任务不存在')
    batch.status = 'cancelled'
    batch.finishedAt = now()
    for (const row of batch.stores) {
      if (row.status === 'pending' || row.status === 'running') {
        row.status = 'cancelled'
        row.detail = '用户取消'
        if (row.jobId) {
          try { this.cancelSyncJob(row.jobId) } catch {}
        }
      }
    }
    await this.persistBatches()
    return this.batchView(batch)
  }

  async tickBatches() {
    if (this.batchTickRunning) return
    this.batchTickRunning = true
    try {
      for (let round = 0; round < 3; round += 1) {
        let batch = [...this.batchTasks.values()].find(item => item.status === 'running')
        if (!batch) {
          batch = [...this.batchTasks.values()].filter(item => item.status === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0]
          if (!batch) return
          batch.status = 'running'
          batch.startedAt = now()
          await this.persistBatches()
        }
        while (batch.status === 'running') {
          const row = batch.stores.find(item => item.status === 'pending' || item.status === 'running')
          if (!row) {
            const failed = batch.stores.filter(item => item.status === 'failed' || item.status === 'partial').length
            const done = batch.stores.filter(item => item.status === 'done').length
            batch.status = failed === 0 ? 'done' : done > 0 ? 'partial' : 'failed'
            batch.finishedAt = now()
            batch.currentJobId = ''
            await this.persistBatches()
            break
          }
          if (row.status === 'pending') {
            if (batch.type === 'login') {
              const session = this.sessionFor(row.id)
              if (session.state !== 'running') {
                row.status = 'failed'
                row.detail = '门店未运行，无法检查登录'
                row.code = 'STORE_NOT_RUNNING'
              } else {
                const login = await session.inspectLogin(session.activeTarget)
                row.status = login.status === 'logged_in' ? 'done' : login.status === 'login_required' ? 'failed' : 'partial'
                row.detail = login.status === 'logged_in' ? '已登录' : login.status === 'login_required' ? '需要登录' : (login.error || '未知')
                row.code = login.status === 'logged_in' ? '' : login.status === 'login_required' ? 'LOGIN_REQUIRED' : 'LOGIN_UNKNOWN'
              }
              await this.persistBatches()
              continue
            }
            if (batch.type === 'reconcile' && !batch.password) {
              row.status = 'failed'
              row.detail = '重启后需重新输入管理员密码'
              row.code = 'CREDENTIALS_REQUIRED'
              await this.persistBatches()
              continue
            }
            try {
              let job
              if (batch.type === 'sync') {
                job = await this.startSyncJob({ from: batch.from, to: batch.to, stores: [row.id], chunk: 'day', cooldown: batch.config.cooldown, pageSize: batch.config.pageSize, resume: true })
              } else {
                job = await this.startReconcileJob({ from: batch.from, to: batch.to, username: batch.config.username || '', password: batch.password, storeId: row.id })
              }
              row.jobId = job.id
              row.status = 'running'
              row.code = ''
              batch.currentJobId = job.id
              await this.persistBatches()
              return
            } catch (error) {
              if (/已有.*任务/.test(String(error.message || error))) return
              row.status = 'failed'
              row.detail = String(error.message || error)
              row.code = this.classifyBatchError(row.detail, 'START_FAILED')
              row.erpCode = this.extractErpErrorCode(row.detail)
              await this.persistBatches()
              continue
            }
          }
          if (row.status === 'running') {
            const job = this.syncJobs.get(row.jobId)
            if (!job) {
              row.status = 'failed'
              row.detail = '任务丢失'
              row.code = 'JOB_LOST'
            } else if (job.status === 'running' || job.status === 'queued') {
              return
            } else if (job.status === 'done') {
              row.status = 'done'
              row.detail = '完成'
              row.code = ''
            } else if (job.status === 'partial') {
              row.status = 'partial'
              row.detail = (job.failedMonths || []).map(item => item.month).join(', ') || '部分完成'
              row.code = 'SYNC_PARTIAL'
            } else {
              row.status = 'failed'
              row.detail = job.error || job.status
              row.code = this.classifyBatchError(row.detail, batch.type === 'reconcile' ? 'RECONCILE_FAILED' : 'SYNC_FAILED')
              row.erpCode = this.extractErpErrorCode(row.detail)
            }
            batch.currentJobId = ''
            await this.persistBatches()
            continue
          }
        }
      }
    } finally {
      this.batchTickRunning = false
    }
  }

  async removeBatch(id) {
    const batch = this.batchTasks.get(id)
    if (!batch) throw new UserError('批处理任务不存在')
    if (batch.status === 'running' || batch.status === 'queued') throw new UserError('运行中的批次不能删除')
    this.batchTasks.delete(id)
    await this.persistBatches()
    return { removed: id }
  }

  async pruneBatches(input = {}) {
    const keepLast = Math.max(1, Math.min(500, Number(input.keepLast) || 20))
    const allowed = new Set(['done', 'failed', 'partial', 'cancelled', 'interrupted'])
    const statuses = Array.isArray(input.statuses) && input.statuses.length > 0 ? new Set(input.statuses.map(item => String(item)).filter(item => allowed.has(item))) : null
    const olderThanDays = Number(input.olderThanDays)
    const cutoff = Number.isFinite(olderThanDays) && olderThanDays > 0 ? Date.now() - olderThanDays * 86400000 : 0
    const terminal = [...this.batchTasks.values()].filter(batch => allowed.has(batch.status)).sort((a, b) => b.createdAt - a.createdAt)
    const selected = terminal.filter(batch => (!statuses || statuses.has(batch.status)) && (cutoff === 0 || (batch.finishedAt || batch.createdAt) < cutoff))
    const keep = new Set(terminal.slice(0, keepLast).map(batch => batch.id))
    const removed = []
    for (const batch of selected) {
      if (keep.has(batch.id) && cutoff === 0) continue
      this.batchTasks.delete(batch.id)
      removed.push(batch.id)
    }
    if (removed.length > 0) await this.persistBatches()
    return { removed, count: removed.length, keepLast, statuses: statuses ? [...statuses] : null, olderThanDays: cutoff ? olderThanDays : null, remaining: this.batchTasks.size }
  }

  async exportBatchCsv(id) {
    const batch = this.batchTasks.get(id)
    if (!batch) throw new UserError('批处理任务不存在')
    const escape = value => '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"'
    const lines = [['batch_id', 'type', 'batch_status', 'from', 'to', 'store_id', 'store_name', 'platform', 'row_status', 'error_code', 'erp_code', 'erp_code_name', 'detail', 'job_id'].map(escape).join(',')]
    for (const row of batch.stores) lines.push([batch.id, batch.type, batch.status, batch.from, batch.to, row.id, row.name, row.platform, row.status, row.code || this.classifyBatchError(row.detail), row.erpCode?.code || '', row.erpCode?.codeName || '', row.detail, row.jobId].map(escape).join(','))
    return '\ufeff' + lines.join('\r\n')
  }

  async persistSyncJobs() {
    const jobs = [...this.syncJobs.values()].map(job => {
      const copy = { ...job }
      delete copy.cancel
      if (typeof copy.output === 'string') copy.output = copy.output.slice(-120000)
      if (copy.log) copy.log = copy.log.slice(-200)
      return copy
    })
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.bridgeJobsFile, JSON.stringify({ at: now(), jobs }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async loadSyncJobs() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.bridgeJobsFile, 'utf8'))
      for (const job of Array.isArray(raw?.jobs) ? raw.jobs : []) {
        if (!job?.id) continue
        if (job.status === 'running' || job.status === 'queued') {
          job.status = 'interrupted'
          job.error = job.error || 'DSH 重启，任务中断'
          job.finishedAt = job.finishedAt || now()
        }
        this.syncJobs.set(job.id, job)
      }
    } catch {}
  }

  async loadFinanceJobs() {
    try {
      const raw = JSON.parse((await fsp.readFile(this.financeJobsFile, 'utf8')).replace(/^\uFEFF/, ''))
      for (const job of Array.isArray(raw?.jobs) ? raw.jobs : []) {
        if (!job?.id) continue
        if (job.status === 'running' || job.status === 'queued') {
          job.status = 'interrupted'
          job.error = job.error || 'DSH 重启，财务批量任务中断'
          job.finishedAt = job.finishedAt || now()
        }
        this.financeJobs.set(job.id, job)
      }
    } catch {}
  }

  async saveFinanceJobs() {
    const jobs = [...this.financeJobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50)
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.financeJobsFile, JSON.stringify({ version: 1, at: now(), jobs }, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  async loadBridgeSchedule() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.bridgeScheduleFile, 'utf8'))
      this.bridgeSchedule = raw && typeof raw === 'object' ? raw : null
    } catch {
      this.bridgeSchedule = null
    }
    return this.bridgeSchedule
  }

  async saveBridgeSchedule(patch = {}) {
    const current = this.bridgeSchedule || await this.loadBridgeSchedule() || {}
    const next = {
      enabled: patch.enabled === undefined ? current.enabled === true : patch.enabled === true,
      dailyAt: /^\d{2}:\d{2}$/.test(String(patch.dailyAt || current.dailyAt || '')) ? String(patch.dailyAt || current.dailyAt) : '02:00',
      stores: Array.isArray(patch.stores) ? patch.stores.map(item => String(item)).filter(Boolean) : Array.isArray(current.stores) ? current.stores : [],
      chunk: ['day', 'biweek', 'month'].includes(patch.chunk) ? patch.chunk : (current.chunk || 'day'),
      cooldown: Math.max(3000, Number(patch.cooldown) || Number(current.cooldown) || 8000),
      pageSize: Math.max(10, Math.min(50, Number(patch.pageSize) || Number(current.pageSize) || 50)),
      loginEnabled: patch.loginEnabled === undefined ? current.loginEnabled !== false : patch.loginEnabled === true,
      syncEnabled: patch.syncEnabled === undefined ? current.syncEnabled !== false : patch.syncEnabled === true,
      reconcileEnabled: patch.reconcileEnabled === undefined ? current.reconcileEnabled !== false : patch.reconcileEnabled === true,
      startStores: patch.startStores === undefined ? current.startStores === true : patch.startStores === true,
      mode: ['manual', 'scheduled', 'unattended'].includes(patch.mode) ? patch.mode : (current.mode || 'manual'),
      autoRetry: patch.autoRetry === undefined ? current.autoRetry === true : patch.autoRetry === true,
      retryLimit: Math.max(0, Math.min(5, Number(patch.retryLimit) || Number(current.retryLimit) || 1)),
      lastRunAt: Number(current.lastRunAt) || 0,
      lastStatus: typeof current.lastStatus === 'string' ? current.lastStatus : '',
      lastRunHistory: Array.isArray(current.lastRunHistory) ? current.lastRunHistory.slice(0, 20) : [],
      lastSyncDate: typeof current.lastSyncDate === 'string' ? current.lastSyncDate : '',
      lastRunDate: typeof current.lastRunDate === 'string' ? current.lastRunDate : '',
      lastBatchIds: Array.isArray(current.lastBatchIds) ? current.lastBatchIds : [],
      lastError: typeof current.lastError === 'string' ? current.lastError : '',
      updatedAt: now(),
    }
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.bridgeScheduleFile, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    this.bridgeSchedule = next
    return next
  }

  async runBridgeScheduleNow(input = {}) {
    const schedule = await this.loadBridgeSchedule()
    if (!schedule) throw new UserError('没有调度配置')
    if (schedule.mode === 'unattended') {
      const capability = await this.capabilityStatus()
      if (capability.headline < 7) throw new UserError('无人值守模式需要 L7 认证，当前 L' + capability.headline)
    }
    const kill = await this.killSwitchState()
    if (kill.active) throw new UserError('Kill switch 已开启，调度被禁止' + (kill.reason ? '：' + kill.reason : ''))
    if (this.bridgeSchedulerRunning) throw new UserError('调度正在执行')
    const date = new Date()
    const today = date.toISOString().slice(0, 10)
    const force = input.force === true
    if (!force) {
      if (schedule.enabled !== true) return schedule
      if ((schedule.lastRunDate || schedule.lastSyncDate) === today) return schedule
      const nowText = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
      if (nowText < schedule.dailyAt) return schedule
    }
    const stores = Array.isArray(schedule.stores) ? schedule.stores.filter(id => this.stores.some(store => store.id === id)) : []
    if (stores.length === 0) throw new UserError('调度没有有效门店')
    this.bridgeSchedulerRunning = true
    const batchIds = []
    const skipped = []
    try {
      const yesterday = new Date(date.getTime() - 86400000).toISOString().slice(0, 10)
      if (schedule.startStores === true) {
        for (const id of stores) {
          try { await this.startStore(id) } catch (error) { skipped.push(id + ': ' + String(error.message || error)) }
        }
      }
      if (schedule.loginEnabled !== false) batchIds.push((await this.startBatch({ type: 'login', stores })).id)
      if (schedule.syncEnabled !== false) batchIds.push((await this.startBatch({ type: 'sync', stores, from: yesterday, to: yesterday })).id)
      if (schedule.reconcileEnabled !== false) {
        const batch = await this.startBatch({ type: 'reconcile', stores, from: yesterday, to: yesterday, username: process.env.ERP_USER || '', password: process.env.ERP_PASSWORD || '' })
        batchIds.push(batch.id)
      }
      schedule.lastRunDate = today
      schedule.lastSyncDate = today
      schedule.lastRunAt = now()
      schedule.lastStatus = skipped.length ? 'partial' : 'started'
      schedule.lastBatchIds = batchIds
      schedule.lastError = skipped.join('; ')
      schedule.lastRunHistory = [{ at: now(), batchIds, skipped, forced: force }, ...(schedule.lastRunHistory || [])].slice(0, 20)
      schedule.updatedAt = now()
      await fsp.writeFile(this.bridgeScheduleFile, JSON.stringify(schedule, null, 2), { encoding: 'utf8', mode: 0o600 })
      this.bridgeSchedule = schedule
      return schedule
    } catch (error) {
      schedule.lastRunAt = now()
      schedule.lastStatus = 'failed'
      schedule.lastError = String(error.message || error)
      schedule.updatedAt = now()
      await fsp.writeFile(this.bridgeScheduleFile, JSON.stringify(schedule, null, 2), { encoding: 'utf8', mode: 0o600 }).catch(() => {})
      this.bridgeSchedule = schedule
      await this.raiseAlert({ level: 'error', code: 'SCHEDULE_FAILED', message: schedule.lastError })
      throw error
    } finally {
      this.bridgeSchedulerRunning = false
    }
  }

  async retryScheduleBatches() {
    const schedule = this.bridgeSchedule || await this.loadBridgeSchedule()
    if (!schedule || schedule.autoRetry !== true) return null
    const retried = Array.isArray(schedule.retriedBatchIds) ? schedule.retriedBatchIds : []
    for (const id of schedule.lastBatchIds || []) {
      if (retried.includes(id)) continue
      const batch = this.batchTasks.get(id)
      if (!batch || !['failed', 'partial'].includes(batch.status)) continue
      const result = await this.autoRetryBatch(id, {})
      schedule.retriedBatchIds = [id, ...retried].slice(0, 20)
      schedule.lastRetryAt = now()
      schedule.lastRetryBatchId = result.id || ''
      await fsp.writeFile(this.bridgeScheduleFile, JSON.stringify(schedule, null, 2), { encoding: 'utf8', mode: 0o600 })
      this.bridgeSchedule = schedule
      return result
    }
    return null
  }

  async checkBridgeSchedule() {
    const schedule = this.bridgeSchedule || await this.loadBridgeSchedule()
    if (!schedule || schedule.enabled !== true || this.bridgeSchedulerRunning) return
    if ((await this.killSwitchState()).active) return
    const date = new Date()
    const today = date.toISOString().slice(0, 10)
    if ((schedule.lastRunDate || schedule.lastSyncDate) === today) { await this.retryScheduleBatches().catch(() => {}); return }
    const nowText = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
    if (nowText < schedule.dailyAt) return
    await this.runBridgeScheduleNow({ force: false })
  }

  async saveReconcileReport(job) {
    if (!job?.result) return null
    await fsp.mkdir(this.bridgeReportsDir, { recursive: true })
    const file = path.join(this.bridgeReportsDir, job.id + '.json')
    await fsp.writeFile(file, JSON.stringify({ id: job.id, from: job.from, to: job.to, at: now(), result: job.result }, null, 2), { encoding: 'utf8', mode: 0o600 })
    job.reportFile = file
    return file
  }

  async listReconcileReports() {
    const files = await fsp.readdir(this.bridgeReportsDir).catch(() => [])
    const reports = []
    for (const name of files.filter(item => item.endsWith('.json')).sort().reverse().slice(0, 50)) {
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(this.bridgeReportsDir, name), 'utf8'))
        reports.push({ id: raw.id, from: raw.from, to: raw.to, at: raw.at, compare: raw.result?.compare || null })
      } catch {}
    }
    return reports
  }

  async readReconcileReport(id) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(id || ''))) throw new UserError('报告 id 非法')
    return JSON.parse(await fsp.readFile(path.join(this.bridgeReportsDir, id + '.json'), 'utf8'))
  }


  listSyncJobs() {
    return [...this.syncJobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20)
  }

  async startSyncJob(input = {}) {
    const from = String(input.from || '').trim()
    const to = String(input.to || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new UserError('from/to 必须是 YYYY-MM-DD')
    if (from > to) throw new UserError('from 不能晚于 to')
    const storeIds = Array.isArray(input.stores) ? input.stores.map(item => String(item)).filter(Boolean) : []
    if (storeIds.length === 0) throw new UserError('至少指定一个门店')
    for (const id of storeIds) this.findStore(id)
    const active = [...this.syncJobs.values()].find(job => job.status === 'running' || job.status === 'queued')
    if (active) throw new UserError('已有同步任务在执行：' + active.id)
    const id = 'sync-' + Date.now() + '-' + (++this.syncJobSeq)
    const script = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'tools', 'sync-platform-orders.mjs')
    const args = [script, '--from', from, '--to', to, '--chunk', String(input.chunk || 'month'), '--stores', storeIds.join(','), '--cooldown', String(Math.max(3000, Number(input.cooldown) || 8000)), '--page-size', String(Math.max(10, Math.min(50, Number(input.pageSize) || 50)))]
    if (input.resume !== false) args.push('--resume')
    const job = { id, status: 'queued', from, to, stores: storeIds, chunk: input.chunk || 'month', cooldown: Number(input.cooldown) || 8000, pageSize: Number(input.pageSize) || 50, createdAt: now(), startedAt: 0, finishedAt: 0, error: '', log: [], months: {}, retryOf: input.retryOf || '' }
    this.syncJobs.set(id, job)
    this.persistSyncJobs().catch(() => {})
    const { spawn } = await import('node:child_process')
    const child = spawn(process.execPath, args, {
      cwd: path.dirname(path.dirname(script)),
      windowsHide: true,
      env: { ...process.env, MERCHANT_WALL_HOST: this.hostOrigin || process.env.DSH_WEB_URL || process.env.MERCHANT_WALL_HOST || '' },
    })
    job.status = 'running'
    job.startedAt = now()
    job.pid = child.pid
    const append = text => {
      for (const line of String(text).split(/\r?\n/)) {
        if (!line.trim()) continue
        job.log.push({ at: now(), line: line.slice(0, 500) })
        const marker = line.match(/^DSH_SYNC_(DONE|FAILED|SKIP)\s+(\S+)\s+(\S+)(?:\s+(.*))?/)
        if (marker) {
          const month = marker[2].slice(0, 7)
          const status = marker[1] === 'DONE' ? 'done' : marker[1] === 'FAILED' ? 'failed' : 'skipped'
          job.months[month] = { month, from: marker[2], to: marker[3], status, orders: Number(marker[4]) || 0, error: status === 'failed' ? String(marker[4] || '').slice(0, 200) : '' }
        }
      }
      if (job.log.length > 400) job.log = job.log.slice(-400)
    }
    child.stdout.on('data', data => append(data))
    child.stderr.on('data', data => append(data))
    child.on('error', error => { job.status = 'failed'; job.error = String(error.message || error); job.finishedAt = now() })
    child.on('exit', code => {
      job.finishedAt = now()
      job.exitCode = code
      if (job.status !== 'cancelled') job.status = code === 0 ? 'done' : 'failed'
      if (code !== 0 && !job.error) job.error = '同步进程退出码 ' + code
      this.persistSyncJobs().catch(() => {})
    })
    job.cancel = () => {
      job.status = 'cancelled'
      job.finishedAt = now()
      try { child.kill() } catch {}
    }
    return this.syncJobView(job)
  }

  syncJobView(job) {
    const months = Object.values(job.months || {})
    const failedCount = months.filter(item => item.status === 'failed').length
    const effectiveStatus = job.status === 'done' && failedCount > 0 ? 'partial' : job.status
    return { id: job.id, kind: job.kind || 'sync', status: effectiveStatus, from: job.from, to: job.to, stores: job.stores, chunk: job.chunk, cooldown: job.cooldown, pageSize: job.pageSize, createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt, exitCode: job.exitCode ?? null, error: job.error, retryOf: job.retryOf || '', hasResult: Boolean(job.result), failedMonths: months.filter(item => item.status === 'failed'), successfulMonths: months.filter(item => item.status === 'done'), skippedMonths: months.filter(item => item.status === 'skipped'), log: job.log.slice(-80) }
  }

  async retrySyncMonth(jobId, month) {
    const job = this.syncJobs.get(jobId)
    if (!job) throw new UserError('同步任务不存在')
    if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new UserError('month 必须是 YYYY-MM')
    const [year, monthNumber] = month.split('-').map(Number)
    const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
    return this.startSyncJob({
      from: month + '-01',
      to: month + '-' + String(last).padStart(2, '0'),
      stores: job.stores,
      chunk: 'month',
      cooldown: job.cooldown,
      pageSize: job.pageSize,
      resume: true,
      retryOf: job.id,
    })
  }

  syncJobResult(id) {
    const job = this.syncJobs.get(id)
    if (!job) throw new UserError('任务不存在')
    return { id: job.id, kind: job.kind || 'sync', status: job.status, result: job.result || null, output: job.output || '' }
  }

  cancelSyncJob(id) {
    const job = this.syncJobs.get(id)
    if (!job) throw new UserError('同步任务不存在')
    if (job.cancel) job.cancel()
    return this.syncJobView(job)
  }

  async loadBridgeRegistry() {
    let stored = {}
    try {
      stored = JSON.parse(await fsp.readFile(this.erpBridgeFile, 'utf8'))
    } catch {}
    return {
      version: 1,
      stores: stored && typeof stored.stores === 'object' && stored.stores ? stored.stores : {},
      skus: stored && typeof stored.skus === 'object' && stored.skus ? stored.skus : {},
      updatedAt: Number(stored?.updatedAt) || 0,
    }
  }

  async saveBridgeRegistry(patch = {}) {
    const current = await this.loadBridgeRegistry()
    const stores = patch.replace === true ? {} : { ...current.stores }
    const skus = patch.replace === true ? {} : { ...current.skus }
    if (patch.stores && typeof patch.stores === 'object') {
      for (const [key, value] of Object.entries(patch.stores)) {
        if (!value || typeof value !== 'object') continue
        const erpStoreId = typeof value.erpStoreId === 'string' ? value.erpStoreId.trim() : ''
        if (!erpStoreId) continue
        stores[key] = {
          erpStoreId,
          platformStoreId: typeof value.platformStoreId === 'string' ? value.platformStoreId.trim() : '',
          physicalStoreId: typeof value.physicalStoreId === 'string' ? value.physicalStoreId.trim() : '',
          aliases: Array.isArray(value.aliases) ? value.aliases.filter(item => typeof item === 'string' && item.trim()).slice(0, 20) : [],
          updatedAt: now(),
        }
      }
    }
    if (patch.skus && typeof patch.skus === 'object') {
      for (const [key, value] of Object.entries(patch.skus)) {
        if (!value || typeof value !== 'object') continue
        const erpSku = typeof value.erpSku === 'string' ? value.erpSku.trim() : ''
        if (!erpSku) continue
        skus[key] = {
          erpSku,
          name: typeof value.name === 'string' ? value.name.trim() : '',
          updatedAt: now(),
        }
      }
    }
    const next = { version: 1, stores, skus, updatedAt: now() }
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.erpBridgeFile, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    const tenants = await this.loadErpTenants()
    const bindingRegistry = await this.loadBindings()
    for (const [storeId, value] of Object.entries(stores)) {
      if (!value?.erpStoreId) continue
      const tenantId = value.tenantId || tenants.defaultTenantId
      const active = bindingRegistry.bindings.find(item => item.storeId === storeId && item.status !== 'disabled' && (item.effectiveTo === '' || item.effectiveTo >= new Date().toISOString().slice(0, 10)))
      if (active) {
        active.tenantId = tenantId
        active.erpStoreId = value.erpStoreId
        active.platformStoreId = value.platformStoreId || active.platformStoreId || ''
        active.updatedAt = now()
      } else {
        bindingRegistry.bindings.push({ id: 'legacy-' + storeId + '-' + Date.now(), storeId, tenantId, erpStoreId: value.erpStoreId, platformStoreId: value.platformStoreId || '', effectiveFrom: '1970-01-01', effectiveTo: '', status: 'active', note: '由旧映射表写入', createdAt: now(), updatedAt: now() })
      }
    }
    await this.saveBindings(bindingRegistry)
    return next
  }

  async loadBindings() {
    let stored = null
    try {
      stored = JSON.parse(await fsp.readFile(this.erpBindingsFile, 'utf8'))
    } catch {}
    if (!stored || !Array.isArray(stored.bindings)) {
      const registry = await this.loadBridgeRegistry()
      const tenants = await this.loadErpTenants()
      const bindings = []
      for (const [storeId, value] of Object.entries(registry.stores || {})) {
        if (!value?.erpStoreId) continue
        bindings.push({
          id: 'migrated:' + storeId,
          storeId,
          tenantId: value.tenantId || tenants.defaultTenantId,
          erpStoreId: value.erpStoreId,
          platformStoreId: value.platformStoreId || '',
          effectiveFrom: '1970-01-01',
          effectiveTo: '',
          status: 'active',
          note: '从旧 erp-bridge.json 迁移',
          createdAt: now(),
          updatedAt: now(),
        })
      }
      const migrated = { version: 1, bindings }
      await this.saveBindings(migrated)
      return migrated
    }
    return { version: 1, bindings: stored.bindings.filter(item => item && item.storeId && item.erpStoreId) }
  }

  async saveBindings(registry) {
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.writeFile(this.erpBindingsFile, JSON.stringify({ version: 1, bindings: registry.bindings || [], updatedAt: now() }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return registry
  }

  async activeBinding(storeId, date = '') {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : new Date().toISOString().slice(0, 10)
    const registry = await this.loadBindings()
    return registry.bindings
      .filter(item => item.storeId === storeId && item.status !== 'disabled' && item.effectiveFrom <= day && (item.effectiveTo === '' || item.effectiveTo >= day))
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] || null
  }

  async upsertBinding(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const tenantId = sanitizeCredentialId(input.tenantId || 'default')
    const erpStoreId = String(input.erpStoreId || '').trim()
    const effectiveFrom = String(input.effectiveFrom || new Date().toISOString().slice(0, 10)).trim()
    const effectiveTo = String(input.effectiveTo || '').trim()
    if (!storeId || !erpStoreId) throw new UserError('storeId 和 erpStoreId 必填')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) throw new UserError('effectiveFrom 必须是 YYYY-MM-DD')
    if (effectiveTo && (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveTo) || effectiveTo < effectiveFrom)) throw new UserError('effectiveTo 必须为空或不早于 effectiveFrom')
    const tenants = await this.loadErpTenants()
    if (!tenants.tenants[tenantId]) throw new UserError('租户不存在：' + tenantId)
    const registry = await this.loadBindings()
    const overlaps = registry.bindings.find(item => item.storeId === storeId && item.status !== 'disabled' && item.effectiveFrom <= (effectiveTo || '9999-12-31') && (item.effectiveTo === '' || item.effectiveTo >= effectiveFrom))
    if (overlaps) throw new UserError('该门店在这个时间段已有绑定：' + overlaps.effectiveFrom + ' ~ ' + (overlaps.effectiveTo || '至今'))
    const binding = {
      id: 'bind-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      storeId, tenantId, erpStoreId,
      platformStoreId: String(input.platformStoreId || '').trim(),
      effectiveFrom, effectiveTo,
      status: input.status === 'disabled' ? 'disabled' : 'active',
      note: String(input.note || ''),
      createdAt: now(), updatedAt: now(),
    }
    registry.bindings.push(binding)
    await this.saveBindings(registry)
    return binding
  }

  async switchBinding(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const tenantId = sanitizeCredentialId(input.tenantId || 'default')
    const erpStoreId = String(input.erpStoreId || '').trim()
    const effectiveFrom = String(input.effectiveFrom || new Date().toISOString().slice(0, 10)).trim()
    if (!storeId || !erpStoreId) throw new UserError('storeId 和 erpStoreId 必填')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) throw new UserError('effectiveFrom 必须是 YYYY-MM-DD')
    const registry = await this.loadBindings()
    const current = registry.bindings
      .filter(item => item.storeId === storeId && item.status !== 'disabled' && item.effectiveFrom <= effectiveFrom && (item.effectiveTo === '' || item.effectiveTo >= effectiveFrom))
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] || null
    if (current && current.tenantId === tenantId && current.erpStoreId === erpStoreId) return { closed: null, binding: current, unchanged: true }
    let closed = null
    if (current) {
      const start = new Date(effectiveFrom + 'T00:00:00Z')
      start.setUTCDate(start.getUTCDate() - 1)
      const previousDay = start.toISOString().slice(0, 10)
      if (current.effectiveFrom < effectiveFrom) {
        current.effectiveTo = previousDay
        current.updatedAt = now()
        closed = { ...current }
      } else {
        current.status = 'disabled'
        current.updatedAt = now()
        closed = { ...current }
      }
      await this.saveBindings(registry)
    }
    const binding = await this.upsertBinding({ storeId, tenantId, erpStoreId, effectiveFrom, effectiveTo: input.effectiveTo || '', platformStoreId: input.platformStoreId || '', note: input.note || '一键切换绑定' })
    return { closed, binding, unchanged: false }
  }

  async disableBinding(id) {
    const registry = await this.loadBindings()
    const binding = registry.bindings.find(item => item.id === id)
    if (!binding) throw new UserError('绑定不存在')
    binding.status = 'disabled'
    binding.updatedAt = now()
    await this.saveBindings(registry)
    return binding
  }

  async removeBinding(id) {
    const registry = await this.loadBindings()
    const binding = registry.bindings.find(item => item.id === id)
    if (!binding) throw new UserError('绑定不存在')
    if (binding.status !== 'disabled') throw new UserError('只能删除已停用的绑定')
    registry.bindings = registry.bindings.filter(item => item.id !== id)
    await this.saveBindings(registry)
    return { deleted: id }
  }

  bridgeStoreMapping(registry, store) {
    if (!store) return null
    return registry.stores[store.id] || registry.stores[store.platformStoreId] || null
  }

  bridgeSkuMapping(registry, sku) {
    if (!sku) return null
    return registry.skus[sku] || null
  }

  async bridgePreflight(storeId, orders = []) {
    const registry = await this.loadBridgeRegistry()
    const store = this.stores.find(item => item.id === storeId)
    if (!store) throw new UserError('店铺不存在：' + storeId)
    const firstDate = Array.isArray(orders) && orders[0]?.date ? String(orders[0].date) : new Date().toISOString().slice(0, 10)
    const binding = await this.activeBinding(storeId, firstDate)
    const legacyMapping = this.bridgeStoreMapping(registry, store)
    const tenants = await this.loadErpTenants()
    const tenantId = binding?.tenantId || legacyMapping?.tenantId || tenants.defaultTenantId
    const config = await this.loadErpConfig(tenantId)
    const erpStoreId = binding?.erpStoreId || legacyMapping?.erpStoreId || ''
    const blockers = []
    const warnings = []
    if (!erpStoreId) blockers.push({ code: 'STORE_MAPPING_MISSING', message: '门店在该业务日期没有有效的 ERP 门店绑定' })
    if (config.mode !== 'read_write') blockers.push({ code: 'WRITE_MODE_OFF', message: 'ERP 桥当前是只读模式，不能写入' })
    const seen = new Set()
    let itemCount = 0
    let amount = 0
    const normalized = []
    for (const order of Array.isArray(orders) ? orders : []) {
      const orderId = String(order?.orderId || order?.order_no || '').trim()
      if (!orderId) { blockers.push({ code: 'ORDER_ID_MISSING', message: '存在缺少订单号的行' }); continue }
      if (seen.has(orderId)) blockers.push({ orderId, code: 'DUPLICATE_ORDER', message: '导入数据内订单号重复' })
      seen.add(orderId)
      const items = Array.isArray(order?.items) ? order.items : []
      if (items.length === 0) blockers.push({ orderId, code: 'ORDER_ITEMS_EMPTY', message: '订单没有商品行' })
      if (items.length > 1) blockers.push({ orderId, code: 'ERP_MULTI_ITEM_UNSUPPORTED', message: 'ERP 当前导入会拆分多商品订单，需先满足订单头+明细契约' })
      for (const item of items) {
        itemCount += 1
        amount += Number(item?.amount) || 0
        const sku = String(item?.sku || '').trim()
        const skuMapping = this.bridgeSkuMapping(registry, sku)
        if (!skuMapping?.erpSku) blockers.push({ orderId, sku, code: 'SKU_MAPPING_MISSING', message: 'SKU 未绑定 ERP SKU' })
        normalized.push({
          order_no: orderId,
          product_name: String(item?.name || '').trim(),
          sku: skuMapping?.erpSku || sku,
          qty: Number(item?.quantity) || 0,
          amount: Number(item?.amount) || 0,
          customer_name: '',
          phone: '',
          delivery_time: String(order?.date || '') + ' 12:00:00',
        })
      }
    }
    if (itemCount === 0) warnings.push('没有商品行')
    if (amount <= 0) warnings.push('导入金额合计为 0')
    return {
      ok: blockers.length === 0,
      store: { id: store.id, name: store.name, platformStoreId: store.platformStoreId || '', erpStoreId, tenantId },
      mode: config.mode,
      totals: { orders: seen.size, items: itemCount, amount: Number(amount.toFixed(2)) },
      blockers,
      warnings,
      rows: normalized,
    }
  }

  async erpWriteTool(name, args = {}, tenantId = '') {
    const config = await this.erpConnectionConfig(tenantId)
    if (config.mode !== 'read_write') throw new UserError('ERP 桥当前是只读模式')
    if (!config.key) throw new UserError('请先填写 ERP MCP Key')
    const allowed = new Set(['orders.import.create'])
    if (!allowed.has(name)) throw new UserError('该工具不在桥接写白名单：' + name)
    const toolArgs = name === 'orders.import.create' ? { body: args } : args
    const result = await erpCallTool(config, 'tools.call', { name, arguments: toolArgs })
    return { isError: result.isError, data: result.json ?? result.text }
  }

  async erpDiscover(keyword = '', includeWrites = false) {    const config = await this.erpConnectionConfig()
    if (!config.key) throw new UserError('请先填写 ERP MCP Key')
    const result = await erpCallTool(config, 'tools.discover', {
      keyword,
      includeWrites: includeWrites === true,
      limit: 100,
    })
    return { isError: result.isError, data: result.json ?? result.text }
  }

  async erpReadTool(name, args = {}, tenantId = '') {
    const allowed = new Set([
      'product.query',
      'product.get',
      'inventory.query',
      'inventory.queryLedger',
      'salesOrder.list',
      'purchaseOrder.list',
      'approval.list',
      'supplier.query',
      'variety.list',
      'item.query',
      'item.get',
      'expense.list',
      'channel.list',
      'channel-store-bind.list',
      'channel-store-binds.resolve.list',
      'channel-product.list',
      'channel-products.matrix.list',
      'channel-products.history.list',
      'store.list',
      'dashboard.kpi',
      'dashboard.profitAnalysis',
      'dashboard.rankings',
      'dashboard.periodStats',
      'dashboard.trend',
      'dashboard.channelCompare',
      'dashboard.inventoryHealth',
      'dashboard.storeCompare',
      'dashboard.channelSplit',
      'dashboard.storeRanking',
      'stats.sale.list',
      'stats.sales.total.list',
      'stats.sales.by-store-day.list',
      'stats.sales.by-channel-month.list',
      'revenue.daily',
      'revenue.reconcile',
      'imports.batch.query',
      'ai.mcp-status.list',
      'ai.capability.list',
      'tools.discover',
    ])
    if (!allowed.has(name)) throw new UserError('该工具不在 Phase 0 只读白名单：' + name)
    const config = await this.erpConnectionConfig(tenantId)
    if (!config.key) throw new UserError('请先填写 ERP MCP Key')
    const result = await erpCallTool(config, name, args)
    return { isError: result.isError, data: result.json ?? result.text }
  }

  async testErpConnection(tenantId = '') {
    const config = await this.loadErpConfig(tenantId)
    let key = ''
    let agentToken = ''
    try {
      key = await this.readSecret(this.tenantSecretId(config.tenantId, 'key'))
      agentToken = await this.readSecret(this.tenantSecretId(config.tenantId, 'token'))
    } catch {}
    if (!key) throw new UserError('请先填写 ERP MCP Key')
    const status = await erpStatus({ endpoint: config.endpoint, key, agentId: config.agentId, agentToken })
    if (status.reachable) await this.saveErpToolsCache(status, config.tenantId)
    return { ...status, enabled: config.enabled, mode: config.mode, configured: true, agentConfigured: Boolean(agentToken && config.agentId), agentId: config.agentId || '' }
  }

  // ---- HTTP --------------------------------------------------------------

  async handleHttp(req, res) {
    try {
      await this.ready
      this.metrics.apiRequests += 1
      // 只服务同源页面请求：浏览器跨站请求会带 Sec-Fetch-Site，直接拒绝；本机 CLI 请求可省略该头。
      if (!isSameOriginRequest(req)) {
        sendJson(res, 403, { error: 'cross-origin request rejected' })
        return
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = url.pathname
      if (!pathname.startsWith(API_PREFIX)) {
        sendJson(res, 404, { error: 'not found' })
        return
      }
      const rest = pathname.slice(API_PREFIX.length).replace(/\/+$/, '')
      const segments = rest.split('/').filter(Boolean)
      const method = (req.method || 'GET').toUpperCase()

      if (method === 'GET' && rest === 'health') {
        sendJson(res, 200, {
          ok: true,
          browser: this.browserInfo(),
          dataDir: this.dataDir,
          uptimeMs: now() - this.startedAt,
          stores: this.stores.length,
          hostOrigin: this.hostOrigin,
          wsPath: WS_PATH,
          metrics: { ...this.metrics, wsClients: this.hub.clients.size },
        })
        return
      }
      if (method === 'GET' && rest === 'state') {
        sendJson(res, 200, {
          stores: this.listStores(),
          physicalStores: this.listPhysicalStores(),
          platformIdPages: this.listPlatformIdPages(),
          latestCollections: this.listLatestCollections(),
          browser: this.browserInfo(),
          dataDir: this.dataDir,
          hostOrigin: this.hostOrigin,
          wsPath: WS_PATH,
        })
        return
      }
      if (method === 'POST' && rest === 'telemetry/events') {
        const body = await readJsonBody(req)
        const session = body?.session && typeof body.session === 'object' ? body.session : {}
        const events = Array.isArray(body?.events) ? body.events : []
        sendJson(res, 200, { ok: true, ...this.recordUxEvents(session, events) })
        return
      }
      if (method === 'GET' && rest === 'telemetry/summary') {
        sendJson(res, 200, { ok: true, ...this.uxTelemetrySummary(Object.fromEntries(url.searchParams)) })
        return
      }
      if (method === 'GET' && rest === 'telemetry/heatmap') {
        sendJson(res, 200, { ok: true, ...this.uxTelemetryHeatmap(Object.fromEntries(url.searchParams)) })
        return
      }
      if (method === 'GET' && rest === 'telemetry/events') {
        sendJson(res, 200, { ok: true, events: this.uxTelemetryEvents(Object.fromEntries(url.searchParams)) })
        return
      }
      if (method === 'GET' && rest === 'erp/tenants') {
        sendJson(res, 200, await this.listErpTenants())
        return
      }
      if (method === 'POST' && rest === 'erp/tenants') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { tenant: await this.createErpTenant(body || {}) })
        return
      }
      if (method === 'POST' && rest === 'erp/tenants/default') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { defaultTenantId: await this.setDefaultErpTenant(String(body?.tenantId || '')) })
        return
      }
      if (segments[0] === 'erp' && segments[1] === 'tenants' && segments.length === 5 && segments[3] === 'admin' && segments[4] === 'test' && method === 'POST') {
        sendJson(res, 200, await this.testTenantAdmin(decodeURIComponent(segments[2])))
        return
      }
      if (segments[0] === 'erp' && segments[1] === 'tenants' && segments.length === 4 && segments[3] === 'admin' && method === 'POST') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { admin: await this.setTenantAdmin(decodeURIComponent(segments[2]), String(body?.username || ''), String(body?.password || '')) })
        return
      }
      if (segments[0] === 'erp' && segments[1] === 'tenants' && segments.length === 4 && segments[3] === 'admin' && method === 'DELETE') {
        sendJson(res, 200, { admin: await this.clearTenantAdmin(decodeURIComponent(segments[2])) })
        return
      }
      if (segments[0] === 'erp' && segments[1] === 'tenants' && segments.length === 3 && method === 'DELETE') {
        sendJson(res, 200, await this.deleteErpTenant(decodeURIComponent(segments[2])))
        return
      }
      if (method === 'GET' && rest === 'bridge/bindings') {
        const storeId = url.searchParams.get('storeId') || ''
        const date = url.searchParams.get('date') || ''
        if (storeId) {
          sendJson(res, 200, { binding: await this.activeBinding(storeId, date) })
        } else {
          const registry = await this.loadBindings()
          sendJson(res, 200, { bindings: registry.bindings })
        }
        return
      }
      if (method === 'POST' && rest === 'bridge/bindings/switch') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.switchBinding(body || {}))
        return
      }
      if (method === 'POST' && rest === 'bridge/bindings') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { binding: await this.upsertBinding(body || {}) })
        return
      }
      if (segments[0] === 'bridge' && segments[1] === 'bindings' && segments.length === 3 && method === 'DELETE') {
        const id = decodeURIComponent(segments[2])
        sendJson(res, 200, url.searchParams.get('purge') === '1' ? await this.removeBinding(id) : { binding: await this.disableBinding(id) })
        return
      }
      if (method === 'GET' && rest === 'erp/status') {
        const status = await this.erpStatusView(url.searchParams.get('refresh') === '1', url.searchParams.get('tenantId') || '')
        sendJson(res, 200, { status })
        return
      }
      if (method === 'GET' && rest === 'erp/tools') {
        const status = await this.erpStatusView(false, url.searchParams.get('tenantId') || '')
        sendJson(res, 200, { endpoint: status.endpoint, toolsAt: status.toolsAt, toolCount: status.toolCount, tools: status.tools })
        return
      }
      if (method === 'GET' && rest === 'bridge-ui') {
        const html = await fsp.readFile(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'lib', 'bridge-ui.html'), 'utf8')
        res.statusCode = 200
        res.setHeader('content-type', 'text/html; charset=utf-8')
        res.end(html)
        return
      }
      if (method === 'GET' && rest === 'erp/capability-schema') {
        sendJson(res, 200, await this.erpCapabilitySchema(url.searchParams.get('name') || ''))
        return
      }
      if (method === 'POST' && rest === 'bridge/import') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.bridgeImport(body || {}))
        return
      }
      if (segments[0] === 'warehouse' && segments[1] === 'jobs' && segments.length === 4 && segments[3] === 'result' && method === 'GET') {
        sendJson(res, 200, this.syncJobResult(decodeURIComponent(segments[2])))
        return
      }
      if (method === 'GET' && rest === 'product/snapshots/history') {
        sendJson(res, 200, { history: await this.productSnapshotHistory(url.searchParams.get('storeId') || '', Number(url.searchParams.get('skuId')) || 0) })
        return
      }
      if (method === 'GET' && rest === 'product/snapshots/compare') {
        sendJson(res, 200, await this.compareProductSnapshots(url.searchParams.get('storeId') || '', Number(url.searchParams.get('skuId')) || 0, Number(url.searchParams.get('fromAt')) || 0, Number(url.searchParams.get('toAt')) || 0))
        return
      }
      if (method === 'POST' && rest === 'finance/export') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.financeExport(body || {}))
        return
      }
      if (method === 'POST' && rest === 'finance/export-all') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.financeExportAll(body || {}))
        return
      }
      if (method === 'GET' && rest === 'finance/export-all') {
        sendJson(res, 200, this.financeExportAllList())
        return
      }
      if (method === 'GET' && segments[0] === 'finance' && segments[1] === 'export-all' && segments[2]) {
        sendJson(res, 200, this.financeExportAllStatus(decodeURIComponent(segments[2])))
        return
      }
      if (method === 'POST' && rest === 'finance/export-task') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.financeCreateExportTask(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/writes/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productWriteDryRun(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/writes/batch/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productBatchWriteDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'writes' && segments[2] === 'batch' && segments.length === 5 && segments[4] === 'jobs' && method === 'POST') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.startProductBatchJob(decodeURIComponent(segments[3]), 'panel') })
        return
      }
      if (method === 'GET' && rest === 'product/batch/jobs') {
        const jobs = await this.loadProductBatchJobs()
        sendJson(res, 200, { jobs: jobs.slice(0, 50) })
        return
      }
      if (method === 'POST' && rest === 'product/content/jobs') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.createContentBatchJob(body || {}) })
        return
      }
      if (method === 'GET' && rest === 'product/content/jobs') {
        sendJson(res, 200, { jobs: (await this.loadContentBatchJobs()).slice(0, 50) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'content' && segments[2] === 'jobs' && segments[3] && method === 'GET') {
        const job = await this.contentBatchJobStatus(decodeURIComponent(segments[3]))
        if (!job) throw new UserError('内容批量任务不存在')
        sendJson(res, 200, { job })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'batch' && segments[2] === 'jobs' && segments[3] && method === 'GET') {
        const job = await this.productBatchJobStatus(decodeURIComponent(segments[3]))
        if (!job) throw new UserError('商品批量任务不存在')
        sendJson(res, 200, { job })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'writes' && segments[2] === 'batch' && segments.length === 5 && method === 'POST') {
        const id = decodeURIComponent(segments[3])
        const body = await readJsonBody(req)
        if (segments[4] === 'approve') {
          const result = await this.approveProductBatchWrite(id, body || {})
          if (result.totals?.failed > 0 && result.totals?.verified === 0) res.statusCode = 409
          sendJson(res, res.statusCode, result)
        } else if (segments[4] === 'restore') {
          const result = await this.restoreProductBatchWrite(id, body || {})
          if (result.totals?.failed > 0) res.statusCode = 409
          sendJson(res, res.statusCode, result)
        } else throw new UserError('未知操作：' + segments[4])
        return
      }
      if (method === 'GET' && rest === 'product/writes') {
        sendJson(res, 200, { approvals: (await this.loadProductApprovals()).filter(item => item.kind === 'single-sku' || item.kind === 'batch-sku') })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'writes' && segments.length === 4 && method === 'POST') {
        const id = decodeURIComponent(segments[2])
        const body = await readJsonBody(req)
        if (segments[3] === 'approve') {
          const result = await this.approveProductWrite(id, body || {})
          if (['failed', 'rollback_failed'].includes(result.approval?.status)) res.statusCode = 409
          sendJson(res, res.statusCode, result)
        } else if (segments[3] === 'reject') sendJson(res, 200, await this.rejectProductWrite(id))
        else if (segments[3] === 'restore') {
          const result = await this.restoreProductWrite(id, body || {})
          if (['restore_failed'].includes(result.approval?.status)) res.statusCode = 409
          sendJson(res, res.statusCode, result)
        } else throw new UserError('未知操作：' + segments[3])
        return
      }
      if (method === 'GET' && rest === 'product/db/status') {
        sendJson(res, 200, this.productDbStatus())
        return
      }
      if (method === 'POST' && rest === 'product/db/sync') {
        sendJson(res, 200, this.productDbSync())
        return
      }
      if (method === 'GET' && rest === 'product/actions') {
        sendJson(res, 200, { actions: this.productStore.actionCatalog() })
        return
      }
      if (method === 'GET' && rest === 'product/db/skus') {
        sendJson(res, 200, { rows: this.productDbSkus({ storeId: url.searchParams.get('storeId') || '', keyword: url.searchParams.get('keyword') || '', tagId: Number(url.searchParams.get('tagId')) || 0, limit: Number(url.searchParams.get('limit')) || 100 }) })
        return
      }
      if (method === 'POST' && rest === 'product/master/merge') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { canonical: this.productStore.mergeCanonical(body?.sourceIds, body?.targetId) })
        return
      }
      if (method === 'POST' && rest === 'product/master/split') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { canonical: this.productStore.splitCanonical(body?.canonicalId, body?.storeId, body?.spuId) })
        return
      }
      if (method === 'PATCH' && segments[0] === 'product' && segments[1] === 'master' && segments[2]) {
        const body = await readJsonBody(req)
        sendJson(res, 200, { canonical: this.productStore.updateCanonical(decodeURIComponent(segments[2]), body || {}) })
        return
      }
      if (method === 'GET' && rest === 'product/field-schema') {
        sendJson(res, 200, PRODUCT_FIELD_SCHEMA)
        return
      }
      if (method === 'GET' && rest === 'product/change-sets') {
        sendJson(res, 200, { changeSets: await this.loadChangeSets() })
        return
      }
      if (method === 'POST' && rest === 'product/change-sets/from-issues') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { changeSet: await this.createChangeSetFromIssues(body || {}) })
        return
      }
      if (method === 'POST' && rest === 'product/change-sets/from-cross-store') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { changeSet: await this.createChangeSetFromCrossStore(body || {}) })
        return
      }
      if (method === 'POST' && rest === 'product/change-sets/from-issue') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { changeSet: await this.createChangeSetFromIssue(body || {}) })
        return
      }
      if (method === 'POST' && rest === 'product/change-sets') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { changeSet: await this.createChangeSet(body || {}) })
        return
      }
      if (method === 'GET' && segments[0] === 'product' && segments[1] === 'change-sets' && segments.length === 3) {
        const changeSet = (await this.loadChangeSets()).find(item => item.id === decodeURIComponent(segments[2]))
        if (!changeSet) throw new UserError('ChangeSet 不存在')
        sendJson(res, 200, { changeSet })
        return
      }
      if (method === 'POST' && segments[0] === 'product' && segments[1] === 'change-sets' && segments.length === 4 && segments[3] === 'preview') {
        sendJson(res, 200, { changeSet: await this.previewChangeSet(decodeURIComponent(segments[2])) })
        return
      }
      if (method === 'POST' && segments[0] === 'product' && segments[1] === 'change-sets' && segments.length === 4 && segments[3] === 'execute') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { changeSet: await this.executeChangeSet(decodeURIComponent(segments[2]), body || {}) })
        return
      }
      if (method === 'POST' && segments[0] === 'product' && segments[1] === 'change-sets' && segments.length === 4 && segments[3] === 'rollback') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { changeSet: await this.rollbackChangeSet(decodeURIComponent(segments[2]), body || {}) })
        return
      }
      if (method === 'POST' && segments[0] === 'product' && segments[1] === 'change-sets' && segments.length === 4 && segments[3] === 'execute-async') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.startChangeSetJob(decodeURIComponent(segments[2]), 'execute', body || {}) })
        return
      }
      if (method === 'POST' && segments[0] === 'product' && segments[1] === 'change-sets' && segments.length === 4 && segments[3] === 'rollback-async') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.startChangeSetJob(decodeURIComponent(segments[2]), 'rollback', body || {}) })
        return
      }
      if (method === 'GET' && rest === 'product/change-set-jobs') {
        sendJson(res, 200, { jobs: (await this.loadChangeSetJobs()).slice(0, 20) })
        return
      }
      if (method === 'GET' && segments[0] === 'product' && segments[1] === 'change-set-jobs' && segments.length === 3) {
        const job = (await this.loadChangeSetJobs()).find(item => item.id === decodeURIComponent(segments[2]))
        if (!job) throw new UserError('ChangeSet 任务不存在')
        sendJson(res, 200, { job })
        return
      }
      if (method === 'POST' && segments[0] === 'product' && segments[1] === 'change-set-jobs' && segments.length === 4 && segments[3] === 'retry') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.retryChangeSetJob(decodeURIComponent(segments[2]), body || {}) })
        return
      }
      if (method === 'POST' && rest === 'product/content/suggest') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.suggestProductContent(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/issue-notes') {
        sendJson(res, 200, await this.listIssueNotes())
        return
      }
      if (method === 'POST' && segments[0] === 'product' && segments[1] === 'issue-notes' && segments.length === 3) {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.setIssueNote(decodeURIComponent(segments[2]), body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/issues/remediation') {
        sendJson(res, 200, { modes: ['auto', 'input', 'manual', 'blocked', 'retry'], types: ISSUE_REMEDIATION })
        return
      }
      if (method === 'GET' && rest === 'product/issues') {
        const storeIds = (url.searchParams.get('storeIds') || '').split(',').map(value => value.trim()).filter(Boolean)
        sendJson(res, 200, await this.productIssues({ storeIds, limit: Number(url.searchParams.get('limit')) || 20 }))
        return
      }
      if (method === 'GET' && rest === 'product/master') {
        sendJson(res, 200, await this.productMaster({ keyword: url.searchParams.get('keyword') || '', limit: Number(url.searchParams.get('limit')) || 500 }))
        return
      }
      if (method === 'POST' && rest === 'product/master/rebuild') {
        await this.productMaster({ rebuild: true })
        sendJson(res, 200, { ok: true })
        return
      }
      if (method === 'POST' && rest === 'product/image/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productImageDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'image' && segments.length === 4 && segments[3] === 'approve' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.approveProductImageWrite(decodeURIComponent(segments[2]), body || {})
        if (!result.verified) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (method === 'POST' && rest === 'product/detail/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productDetailDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'detail' && segments.length === 4 && segments[3] === 'approve' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.approveProductDetailWrite(decodeURIComponent(segments[2]), body || {})
        if (!result.verified) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (method === 'POST' && rest === 'product/title/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productTitleDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'title' && segments.length === 4 && segments[3] === 'approve' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.approveProductTitleWrite(decodeURIComponent(segments[2]), body || {})
        if (!result.verified) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (segments[0] === 'product' && segments[1] === 'category' && segments[2] === 'migrate' && segments.length === 5 && segments[4] === 'restore' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.restoreCategoryMigration(decodeURIComponent(segments[3]), body || {})
        if (!result.verified) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (method === 'GET' && rest === 'product/activity/plans') {
        sendJson(res, 200, { plans: await this.loadActivityPlans() })
        return
      }
      if (method === 'POST' && rest === 'product/activity/plans') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { plan: await this.createActivityPlan(body || {}) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'activity' && segments[2] === 'plans' && segments.length === 4 && method === 'DELETE') {
        sendJson(res, 200, await this.removeActivityPlan(decodeURIComponent(segments[3])))
        return
      }
      if (method === 'POST' && rest === 'product/activity/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, this.productActivityPreview(body || {}))
        return
      }
      if (method === 'GET' && rest === 'models') {
        sendJson(res, 200, { models: this.modelTelemetry.listModels(), status: this.modelTelemetry.status() })
        return
      }
      if (method === 'POST' && rest === 'models') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { model: this.modelTelemetry.upsertModel(body || {}) })
        return
      }
      if (method === 'POST' && rest === 'models/import') {
        const body = await readJsonBody(req)
        const dir = String(body?.dir || this.modelUsageDirs[0] || '')
        if (!dir) throw new UserError('未配置模型日志目录：请在数据目录的 model-telemetry-config.json 中设置 usageDirs，或在请求中传 dir')
        sendJson(res, 200, { dir, ...this.modelTelemetry.importUsageDirectory(dir, { storeId: body?.storeId, channel: body?.channel }) })
        return
      }
      if (segments[0] === 'models' && segments[1] === 'usage' && segments[2] && segments[3] === 'attribution' && method === 'PATCH') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { usage: this.modelTelemetry.attributeUsage(Number(segments[2]), String(body?.storeId || ''), String(body?.channel || '')) })
        return
      }
      if (segments[0] === 'models' && segments[1] && segments[2] === 'roi' && segments[3] === 'context' && method === 'GET') {
        sendJson(res, 200, await this.modelRoiContext(decodeURIComponent(segments[1]), { from: Number(url.searchParams.get('from')) || undefined, to: Number(url.searchParams.get('to')) || undefined, bucket: url.searchParams.get('bucket') || 'hour', storeId: url.searchParams.get('storeId') || '' }))
        return
      }
      if (segments[0] === 'models' && segments[1] && segments[2] === 'usage' && method === 'POST') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { usage: this.modelTelemetry.recordUsage({ ...(body || {}), modelId: decodeURIComponent(segments[1]) }) })
        return
      }
      if (segments[0] === 'models' && segments[1] && segments[2] === 'roi' && method === 'GET') {
        sendJson(res, 200, this.modelTelemetry.roiReport({ modelId: decodeURIComponent(segments[1]), from: Number(url.searchParams.get('from')) || undefined, to: Number(url.searchParams.get('to')) || undefined, bucket: url.searchParams.get('bucket') || 'hour' }))
        return
      }
      if (method === 'GET' && rest === 'promotion/budget/jobs') {
        sendJson(res, 200, await this.promotionJobs(Number(url.searchParams.get('limit')) || 20))
        return
      }
      if (method === 'POST' && rest === 'promotion/budget/jobs') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.createPromotionJob(body || {}) })
        return
      }
      if (segments[0] === 'promotion' && segments[1] === 'budget' && segments[2] === 'jobs' && segments.length === 5 && segments[4] === 'retry' && method === 'POST') {
        sendJson(res, 200, { job: await this.retryPromotionJob(decodeURIComponent(segments[3])) })
        return
      }
      if (segments[0] === 'promotion' && segments[1] === 'budget' && segments[2] === 'jobs' && segments.length === 4 && method === 'GET') {
        const jobs = await this.promotionJobs(100)
        const job = jobs.jobs.find(item => item.id === decodeURIComponent(segments[3]))
        if (!job) { sendJson(res, 404, { error: '预算任务不存在' }); return }
        sendJson(res, 200, { job })
        return
      }
      if (method === 'GET' && rest === 'promotion/preflight') {
        const storeId = String(url.searchParams.get('storeId') || '')
        sendJson(res, 200, await this.promotionPreflight(storeId))
        return
      }
      if (method === 'POST' && rest === 'promotion/capture-budget-api') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.capturePromotionBudgetApi(String(body?.storeId || '')))
        return
      }
      if (method === 'GET' && rest === 'promotion/adjustments') {
        sendJson(res, 200, await this.promotionAdjustmentHistory(String(url.searchParams.get('storeId') || ''), Number(url.searchParams.get('limit')) || 50))
        return
      }
      if (method === 'POST' && rest === 'promotion/snapshot') {
        sendJson(res, 200, await this.capturePromotionSnapshots())
        return
      }
      if (method === 'POST' && rest === 'promotion/budget/adjust') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.adjustPromotionBudget(body || {}))
        return
      }
      if (method === 'GET' && rest === 'promotion/budgets/history') {
        sendJson(res, 200, await this.promotionBudgetHistory(String(url.searchParams.get('storeId') || '')))
        return
      }
      if (method === 'GET' && rest === 'promotion/budgets') {
        const stores = String(url.searchParams.get('stores') || '').split(',').map(item => item.trim()).filter(Boolean)
        sendJson(res, 200, await this.promotionBudgets({ storeIds: stores }))
        return
      }
      if (method === 'GET' && rest === 'product/discounts/history') {
        const storeId = String(url.searchParams.get('storeId') || '')
        const skuId = Number(url.searchParams.get('skuId')) || 0
        const history = await this.loadDiscountHistory()
        const events = []
        for (const snapshot of history.snapshots || []) {
          for (const row of snapshot.rows || []) {
            if (storeId && row.storeId !== storeId) continue
            if (skuId && Number(row.skuId) !== skuId) continue
            events.push({ at: snapshot.at, ...row })
          }
        }
        sendJson(res, 200, { events: events.slice(-200), snapshots: history.snapshots?.length || 0 })
        return
      }
      if (method === 'GET' && rest === 'discount/join/contract') {
        sendJson(res, 200, await this.loadActivityJoinContract())
        return
      }
      if (method === 'POST' && rest === 'discount/join/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.discountJoinPreview(body || {}))
        return
      }
      if (method === 'POST' && rest === 'discount/join/apply') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.discountJoinApply(body || {}))
        return
      }
      if (method === 'POST' && rest === 'discount/join/readback') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.discountJoinReadback(body || {}))
        return
      }
      if (method === 'POST' && rest === 'discount/join/rollback') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.discountJoinRollback(body || {}))
        return
      }
      if (method === 'POST' && rest === 'discount/offline/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.discountOfflinePreview(body || {}))
        return
      }
      if (method === 'POST' && rest === 'discount/offline/apply') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.discountOfflineApply(body || {}))
        return
      }
      if (method === 'POST' && rest === 'discount/links/plan') {
        const body = await readJsonBody(req)
        sendJson(res, 200, this.discountStore.planLinks(body || {}))
        return
      }
      if (method === 'POST' && rest === 'discount/links/desired') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, this.discountStore.setDesiredState(body || {}))
        return
      }
      if (method === 'POST' && rest === 'maintenance/cleanup-offpolicy') {
        const access = await this.checkRole(req, 'admin.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无维护权限', role: access.role }); return }
        const body = await readJsonBody(req)
        if (body?.confirm !== true) throw new UserError('清理越界记录必须显式 confirm=true')
        sendJson(res, 200, await this.cleanupOffPolicyRecords())
        return
      }
      if (method === 'GET' && rest === 'platform/summary') {
        sendJson(res, 200, this.platformStore.summary())
        return
      }
      if (method === 'POST' && rest === 'platform/projections/apply') {
        const body = await readJsonBody(req)
        sendJson(res, 200, this.platformStore.applyProjection(String(body?.entityType || ''), body?.confirm === true))
        return
      }
      if (method === 'POST' && rest === 'platform/backfill-values') {
        sendJson(res, 200, this.platformStore.backfillValues())
        return
      }
      if (method === 'GET' && rest === 'platform/dictionary') {
        sendJson(res, 200, { entityType: url.searchParams.get('entityType') || '', fields: this.platformStore.dictionary(url.searchParams.get('entityType') || '') })
        return
      }
      if (method === 'GET' && rest === 'platform/projections/sql') {
        sendJson(res, 200, this.platformStore.projectionSql(url.searchParams.get('entityType') || ''))
        return
      }
      if (method === 'GET' && rest === 'platform/projections') {
        sendJson(res, 200, this.platformStore.projectionProposal(url.searchParams.get('entityType') || ''))
        return
      }
      if (method === 'GET' && rest === 'platform/fields') {
        sendJson(res, 200, { fields: this.platformStore.fields(url.searchParams.get('entityType') || '', url.searchParams.get('storeId') || '') })
        return
      }
      if (segments[0] === 'platform' && segments[1] === 'values' && segments[2] && method === 'GET') {
        sendJson(res, 200, { entityId: decodeURIComponent(segments[2]), values: this.platformStore.values(decodeURIComponent(segments[2])) })
        return
      }
      if (segments[0] === 'platform' && segments[1] === 'entities' && segments[2] && method === 'GET') {
        const entity = this.platformStore.entity(decodeURIComponent(segments[2]))
        if (!entity) throw new UserError('平台实体不存在')
        sendJson(res, 200, { entity })
        return
      }
      if (method === 'GET' && rest === 'platform/entities') {
        sendJson(res, 200, { entities: this.platformStore.entities(url.searchParams.get('entityType') || '', url.searchParams.get('storeId') || '', Number(url.searchParams.get('limit')) || 100) })
        return
      }
      if (method === 'GET' && rest === 'discount/links') {
        sendJson(res, 200, { links: this.discountStore.listLinks(Number(url.searchParams.get('limit')) || 200) })
        return
      }
      if (method === 'POST' && rest === 'discount/backfill-names') {
        sendJson(res, 200, this.discountStore.backfillActivityNames())
        return
      }
      if (method === 'GET' && rest === 'discount/summary') {
        sendJson(res, 200, this.discountStore.summary())
        return
      }
      if (method === 'GET' && rest === 'discount/sku-links') {
        const storeId = url.searchParams.get('storeId') || ''
        const skuIds = String(url.searchParams.get('skuIds') || '').split(',').map(item => Number(item.trim())).filter(Boolean)
        sendJson(res, 200, { links: this.discountStore.listSkuLinks(storeId, skuIds) })
        return
      }
      if (segments[0] === 'discount' && segments[1] === 'activities' && segments[2] && segments[3] === 'skus' && method === 'GET') {
        sendJson(res, 200, { links: this.discountStore.activitySkus(decodeURIComponent(segments[2])) })
        return
      }
      if (method === 'POST' && rest === 'product/activity-gap/scan') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productActivityGapScan(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/activity-gap/join-preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productActivityGapJoinPreview(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/discounts') {
        const stores = String(url.searchParams.get('stores') || '').split(',').map(item => item.trim()).filter(Boolean)
        sendJson(res, 200, await this.productDiscountsAggregate({ storeIds: stores }))
        return
      }
      if (method === 'GET' && rest === 'product/drafts') {
        sendJson(res, 200, { drafts: await this.loadProductDrafts() })
        return
      }
      if (method === 'POST' && rest === 'product/drafts') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { draft: await this.createProductDraft(body || {}) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'drafts' && segments.length === 3 && method === 'DELETE') {
        sendJson(res, 200, await this.removeProductDraft(decodeURIComponent(segments[2])))
        return
      }
      if (method === 'GET' && rest === 'product/recycle') {
        sendJson(res, 200, { items: await this.loadProductRecycle() })
        return
      }
      if (method === 'POST' && rest === 'product/recycle') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { item: await this.addProductToRecycle(body || {}) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'recycle' && segments.length === 4 && segments[3] === 'restore' && method === 'POST') {
        sendJson(res, 200, await this.restoreProductFromRecycle(decodeURIComponent(segments[2])))
        return
      }
      if (method === 'POST' && rest === 'product/create/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productCreatePreview(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/delete/preview') {
        sendJson(res, 200, await this.productDeletePreview(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0))
        return
      }
      if (method === 'GET' && rest === 'product/detail') {
        const storeId = url.searchParams.get('storeId') || ''
        const spuId = Number(url.searchParams.get('spuId')) || 0
        sendJson(res, 200, { detail: await this.readProductDetail(storeId, spuId) })
        return
      }
      if (method === 'POST' && rest === 'product/delete/apply') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productDeleteApply(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/category/migrate/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productCategoryMigrateDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'category' && segments[2] === 'migrate' && segments.length === 5 && segments[4] === 'approve' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.approveProductCategoryMigrate(decodeURIComponent(segments[3]), body || {})
        if (!result.verified) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (method === 'POST' && rest === 'product/category/plan') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productCategoryPlan(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/category/preflight') {
        sendJson(res, 200, await this.productCategoryPreflight(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0, Number(url.searchParams.get('categoryId')) || 0))
        return
      }
      if (method === 'POST' && rest === 'product/category/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productCategoryDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'category' && segments.length === 4 && segments[3] === 'approve' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.approveProductCategoryWrite(decodeURIComponent(segments[2]), body || {})
        if (!result.verified) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (method === 'GET' && rest === 'product/categories') {
        sendJson(res, 200, { categories: this.productCategories(url.searchParams.get('storeId') || '') })
        return
      }
      if (method === 'POST' && rest === 'product/sync-all') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productSyncAll(body || {}))
        return
      }
      if (method === 'GET' && rest === 'capabilities') {
        sendJson(res, 200, this.capabilities.matrix())
        return
      }
      if (method === 'GET' && rest === 'capabilities/base') {
        sendJson(res, 200, this.basePrimitives)
        return
      }
      if (method === 'GET' && rest === 'capabilities/coverage') {        const items = Array.isArray(this.basePrimitives.primitives) ? this.basePrimitives.primitives : []
        const byDisposition = {}
        const byDomain = {}
        const byDecision = {}
        for (const item of items) {
          byDisposition[item.disposition || 'unknown'] = (byDisposition[item.disposition || 'unknown'] || 0) + 1
          byDomain[item.domain || 'unknown'] = (byDomain[item.domain || 'unknown'] || 0) + 1
          byDecision[item.decision || 'unknown'] = (byDecision[item.decision || 'unknown'] || 0) + 1
        }
        sendJson(res, 200, {
          baseCount: items.length,
          mapped: items.filter((item) => item.disposition === 'mapped').length,
          unmapped: items.filter((item) => item.disposition !== 'mapped').length,
          byDisposition,
          byDomain,
          byDecision,
        })
        return
      }
      if (method === 'GET' && rest === 'capabilities/base-reconciliation') {
        sendJson(res, 200, this.baseReconciliation())
        return
      }
      if (method === 'GET' && rest === 'capabilities/category-reconciliation') {
        sendJson(res, 200, this.categoryReconciliation())
        return
      }
      if (method === 'GET' && rest === 'action-ledger') {
        sendJson(res, 200, { runs: this.actionLedger.list(Number(url.searchParams.get('limit')) || 100) })
        return
      }
      if (method === 'GET' && segments[0] === 'capabilities' && segments.length === 2) {
        const platform = decodeURIComponent(segments[1])
        sendJson(res, 200, { platform, actions: this.capabilities.list(platform) })
        return
      }
      if (method === 'GET' && rest === 'product/data-status') {
        sendJson(res, 200, await this.productDataStatus(url.searchParams.get('storeId') || ''))
        return
      }
      if (method === 'GET' && rest === 'product/data-status-all') {
        sendJson(res, 200, await this.productDataStatusAll())
        return
      }
      if (method === 'POST' && rest === 'product/category-actions/preflight') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productCategoryActionPreflight(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/tag-structure/preflight') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productTagStructurePreflight(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/tags/tree') {
        sendJson(res, 200, await this.productTagTree(url.searchParams.get('storeId') || ''))
        return
      }
      if (method === 'POST' && rest === 'product/tags/tree/sync') {
        const body = await readJsonBody(req)
        const storeId = String(body?.storeId || '')
        const tags = await this.readStoreProductTags(storeId)
        sendJson(res, 200, { storeId, tags })
        return
      }
      if (method === 'POST' && rest === 'product/tags/links/sync') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.syncStoreTagLinks(String(body?.storeId || '')))
        return
      }
      if (method === 'POST' && rest === 'product/account-copy/scan') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.accountCopyScan(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/account-copy/draft') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.accountCopyDraft(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/account-copy/validate') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.accountCopyValidate(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/account-copy/start') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.startAccountCopy(body || {}) })
        return
      }
      if (method === 'POST' && rest === 'product/account-copy/retry') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.retryAccountCopy(String(body?.id || '')) })
        return
      }
      if (method === 'GET' && rest === 'product/account-copy/jobs') {
        sendJson(res, 200, { jobs: await this.accountCopyJobStatus() })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'account-copy' && segments[2] === 'jobs' && segments[3] && method === 'GET') {
        const job = await this.accountCopyJobStatus(decodeURIComponent(segments[3]))
        if (!job) throw new UserError('账户复制任务不存在')
        sendJson(res, 200, { job })
        return
      }
      if (method === 'GET' && rest === 'product/migration/category-map') {
        sendJson(res, 200, { map: await this.migrationCategoryMap() })
        return
      }
      if (method === 'POST' && rest === 'product/migration/category-map') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { map: await this.saveMigrationCategoryMap(body?.map || {}) })
        return
      }
      if (method === 'POST' && rest === 'product/migration/batch') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.startMigrationBatch(body || {}) })
        return
      }
      if (method === 'GET' && rest === 'product/migration/batch/jobs') {
        sendJson(res, 200, { jobs: (await this.loadMigrationJobs()).slice(0, 50) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'migration' && segments[2] === 'batch' && segments[3] === 'jobs' && segments[4] && method === 'GET') {
        const job = await this.migrationJobStatus(decodeURIComponent(segments[4]))
        if (!job) throw new UserError('迁移任务不存在')
        sendJson(res, 200, { job })
        return
      }
      if (method === 'POST' && rest === 'product/migration/create') {
        const access = await this.checkRole(req, 'product.write')
        if (!access.allowed) { sendJson(res, 403, { error: '当前角色无商品写权限', role: access.role }); return }
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productMigrationCreate(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/migration/validate') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productMigrationValidate(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/migration/draft') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productMigrationDraft(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/migration/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productMigrationPreview(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/category/tree') {
        sendJson(res, 200, await this.categoryTree())
        return
      }
      if (method === 'POST' && rest === 'product/category/tree') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.importCategoryTree(body?.nodes))
        return
      }
      if (method === 'POST' && rest === 'product/category/tree/sync') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.syncPlatformCategoryTree(String(body?.storeId || '')))
        return
      }
      if (method === 'POST' && rest === 'product/category/batch/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productCategoryBatchPreview(body || {}))
        return
      }
      if (method === 'GET' && rest === 'rbac/check') {
        const permission = String(url.searchParams.get('permission') || '').trim()
        const storeId = String(url.searchParams.get('storeId') || '').trim()
        if (permission === '') { sendJson(res, 400, { error: 'permission 必填' }); return }
        const access = await this.checkRole(req, permission, storeId)
        sendJson(res, 200, { role: access.role, user: access.user, permission, storeId, allowed: access.allowed, storeAllowed: access.storeAllowed, permissions: access.permissions, stores: access.stores })
        return
      }
      if (method === 'GET' && rest === 'rbac') {
        const config = await this.rbacConfig()
        sendJson(res, 200, { mode: 'local-role-gate', note: '本地角色闸门，不是登录认证；生产必须接 SSO/账号', defaultRole: config.defaultRole, roles: config.roles, users: (config.users || []).map(user => ({ name: user.name, role: user.role, stores: user.stores })) })
        return
      }
      if (method === 'POST' && rest === 'product/category/batch/apply') {
        const body = await readJsonBody(req)
        const access = await this.checkRole(req, 'product.write', String(body?.storeId || ''))
        if (!access.allowed) { sendJson(res, 403, { error: access.storeAllowed ? '当前角色无商品写权限' : '当前角色无该门店权限', role: access.role, storeId: access.storeId }); return }
        sendJson(res, 200, await this.productCategoryBatchApply(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/tags/associations') {
        const storeId = url.searchParams.get('storeId') || ''
        const spuIds = String(url.searchParams.get('spuIds') || '').split(',').map(item => Number(item.trim())).filter(Boolean)
        sendJson(res, 200, await this.productTagAssociations(storeId, spuIds))
        return
      }
      if (method === 'POST' && rest === 'product/tags/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productTagDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'tags' && segments.length === 4 && segments[3] === 'approve' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.approveProductTagWrite(decodeURIComponent(segments[2]), body || {})
        if (result.totals.failed > 0) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (method === 'GET' && rest === 'product/tags') {
        sendJson(res, 200, { tags: await this.productTags(url.searchParams.get('storeId') || '') })
        return
      }
      if (method === 'GET' && rest === 'product/targets') {
        sendJson(res, 200, { targets: await this.storeTargets(url.searchParams.get('storeId') || '') })
        return
      }
      if (method === 'GET' && rest === 'product/edit-probe') {
        sendJson(res, 200, await this.probeProductEdit(url.searchParams.get('storeId') || '', url.searchParams.get('name') || ''))
        return
      }
      if (method === 'POST' && segments[0] === 'stores' && segments.length === 4 && segments[2] === 'network-capture') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.captureNetwork(decodeURIComponent(segments[1]), Number(body?.seconds) || 20))
        return
      }
      if (method === 'GET' && rest === 'product/ui-probe') {
        sendJson(res, 200, await this.probeProductUi(url.searchParams.get('storeId') || ''))
        return
      }
      if (method === 'POST' && rest === 'product/alerts/scan') {
        sendJson(res, 200, await this.scanProductAlerts())
        return
      }
      if (method === 'GET' && rest === 'product/audit.csv') {
        const csv = await this.productAuditCsv(Number(url.searchParams.get('limit')) || 500)
        res.statusCode = 200
        res.setHeader('Content-Type', 'text/csv; charset=utf-8')
        res.setHeader('Content-Disposition', 'attachment; filename="product-audit.csv"')
        res.end('\ufeff' + csv)
        return
      }
      if (method === 'GET' && rest === 'product/audit') {
        sendJson(res, 200, { rows: await this.productAudit(Number(url.searchParams.get('limit')) || 100) })
        return
      }
      if (method === 'GET' && rest === 'product/save-templates') {
        sendJson(res, 200, { templates: await this.listSaveTemplates() })
        return
      }
      if (method === 'POST' && rest === 'product/save-templates/prune') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.pruneSaveTemplates(Number(body?.maxAgeDays) || 30))
        return
      }
      if (method === 'POST' && rest === 'product/save-template/capture') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.captureSaveTemplate(String(body?.storeId || ''), Number(body?.spuId) || 0))
        return
      }
      if (method === 'POST' && rest === 'product/save-template/capture-jobs') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.startTemplateCaptureJob(String(body?.storeId || ''), Number(body?.spuId) || 0) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'save-template' && segments[2] === 'capture-jobs' && segments[3] && method === 'GET') {
        const job = await this.templateCaptureJobStatus(decodeURIComponent(segments[3]))
        if (!job) throw new UserError('模板捕获任务不存在')
        sendJson(res, 200, { job })
        return
      }
      if (method === 'POST' && rest === 'product/save-template') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.saveSaveTemplate(String(body?.storeId || ''), Number(body?.spuId) || 0, body?.payload || null))
        return
      }
      if (method === 'GET' && rest === 'product/save-template') {
        sendJson(res, 200, { payload: await this.getSaveTemplate(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0) })
        return
      }
      if (method === 'GET' && rest === 'product/save-probe') {
        sendJson(res, 200, await this.probeProductSavePayload(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0))
        return
      }
      if (method === 'GET' && rest === 'product/field-probe') {
        let values = []
        try { values = JSON.parse(url.searchParams.get('values') || '[]') } catch { values = [] }
        sendJson(res, 200, await this.probeProductFieldPayload(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0, url.searchParams.get('field') || '', values))
        return
      }
      if (method === 'GET' && rest === 'product/presale/preflight') {
        sendJson(res, 200, await this.productPresalePreflight(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0))
        return
      }
      if (method === 'GET' && rest === 'product/detail') {
        sendJson(res, 200, await this.productRawDetail(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0))
        return
      }
      if (method === 'POST' && rest === 'product/attributes/dry-run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productAttributeDryRun(body || {}))
        return
      }
      if (segments[0] === 'product' && segments[1] === 'attributes' && segments.length === 4 && segments[3] === 'approve' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.approveProductAttributeWrite(decodeURIComponent(segments[2]), body || {})
        if (!result.verified) res.statusCode = 409
        sendJson(res, res.statusCode, result)
        return
      }
      if (method === 'GET' && rest === 'product/attributes') {
        sendJson(res, 200, await this.productAttributes(url.searchParams.get('storeId') || '', Number(url.searchParams.get('spuId')) || 0))
        return
      }
      if (method === 'GET' && rest === 'product/rules') {
        sendJson(res, 200, { rules: await this.loadProductRules() })
        return
      }
      if (method === 'POST' && rest === 'product/rules') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { rule: await this.createProductRule(body || {}) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'rules' && segments.length === 4 && method === 'POST') {
        const id = decodeURIComponent(segments[2])
        const body = await readJsonBody(req)
        if (segments[3] === 'run') sendJson(res, 200, await this.runProductRule(id, body || {}))
        else if (segments[3] === 'disable') {
          const rules = await this.loadProductRules()
          const rule = rules.find(item => item.id === id)
          if (!rule) throw new UserError('商品规则不存在')
          rule.enabled = false
          await this.saveProductRules(rules)
          sendJson(res, 200, { rule })
        } else throw new UserError('未知操作：' + segments[3])
        return
      }
      if (method === 'GET' && rest === 'product/plans') {
        sendJson(res, 200, { plans: await this.loadProductPlans() })
        return
      }
      if (method === 'POST' && rest === 'product/plans') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { plan: await this.createProductPlan(body || {}) })
        return
      }
      if (segments[0] === 'product' && segments[1] === 'plans' && segments.length === 4 && method === 'POST') {
        const id = decodeURIComponent(segments[2])
        const body = await readJsonBody(req)
        if (segments[3] === 'run') sendJson(res, 200, await this.runProductPlan(id, body || {}))
        else if (segments[3] === 'disable') {
          const plans = await this.loadProductPlans()
          const plan = plans.find(item => item.id === id)
          if (!plan) throw new UserError('商品计划不存在')
          plan.enabled = false
          await this.saveProductPlans(plans)
          sendJson(res, 200, { plan })
        } else throw new UserError('未知操作：' + segments[3])
        return
      }
      if (method === 'POST' && rest === 'product/batches/snapshot') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productBatchSnapshot(body || {}))
        return
      }
      if (method === 'POST' && rest === 'product/batches/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.productBatchPreview(body || {}))
        return
      }
      if (method === 'GET' && rest === 'product/snapshots') {
        const storeId = url.searchParams.get('storeId') || ''
        if (storeId) {
          sendJson(res, 200, { snapshot: await this.loadProductSnapshot(storeId) })
        } else {
          const files = await fsp.readdir(this.productDir).catch(() => [])
          const snapshots = []
          for (const file of files.filter(item => item.endsWith('.json'))) {
            try {
              const payload = JSON.parse(await fsp.readFile(path.join(this.productDir, file), 'utf8'))
              snapshots.push({ storeId: payload.storeId, storeName: payload.storeName, total: payload.total, at: payload.at, count: Array.isArray(payload.products) ? payload.products.length : 0 })
            } catch {}
          }
          sendJson(res, 200, { snapshots })
        }
        return
      }
      if (method === 'POST' && rest === 'batch/tasks/prune') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.pruneBatches(body || {}))
        return
      }
      if (segments[0] === 'batch' && segments[1] === 'tasks' && segments.length === 3 && method === 'DELETE') {
        sendJson(res, 200, await this.removeBatch(decodeURIComponent(segments[2])))
        return
      }
      if (segments[0] === 'batch' && segments[1] === 'tasks' && segments.length === 4 && segments[3] === 'diagnose' && method === 'GET') {
        sendJson(res, 200, this.diagnoseBatch(decodeURIComponent(segments[2])))
        return
      }
      if (method === 'GET' && rest === 'batch/health') {
        sendJson(res, 200, await this.healthReport())
        return
      }
      if (method === 'POST' && rest === 'batch/daily-ops') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.dailyOps(body || {}))
        return
      }
      if (method === 'GET' && rest === 'config') {
        sendJson(res, 200, await this.configSummary())
        return
      }
      if (method === 'POST' && rest === 'config/reload-policies') {
        await this.loadLocalPolicies()
        sendJson(res, 200, { testStoreIds: [...this.testStoreIds], promotionDefaultStoreIds: this.promotionDefaultStoreIds, modelUsageDirs: this.modelUsageDirs })
        return
      }
      if (method === 'GET' && rest === 'capability/controls') {
        sendJson(res, 200, this.controlStandards())
        return
      }
      if (method === 'POST' && rest === 'capability/controls/check') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.runControlGate(body || {}))
        return
      }
      if (method === 'GET' && rest === 'capability/gate') {
        sendJson(res, 200, await this.capabilityGateState())
        return
      }
      if (method === 'POST' && rest === 'capability/gate/check') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.runCapabilityGate(body || {}))
        return
      }
      if (method === 'GET' && rest === 'capability/passport') {
        sendJson(res, 200, await this.capabilityPassport())
        return
      }
      if (method === 'GET' && rest === 'capability/status') {
        sendJson(res, 200, await this.capabilityStatus())
        return
      }
      if (method === 'POST' && rest === 'capability/certify') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { certification: await this.certifyCapability(body || {}) })
        return
      }
      if (method === 'GET' && rest === 'capability/kill-switch') {
        sendJson(res, 200, await this.killSwitchState())
        return
      }
      if (method === 'POST' && rest === 'capability/kill-switch') {
        const body = await readJsonBody(req)
        const state = await this.setKillSwitch(body || {})
        if (state.active) await this.raiseAlert({ level: 'critical', code: 'KILL_SWITCH', message: state.reason || 'Kill switch 已开启', context: state })
        sendJson(res, 200, state)
        return
      }
      if (segments[0] === 'promotion' && segments[1] === 'alerts' && segments.length === 4 && method === 'POST' && segments[3] === 'preview') {
        sendJson(res, 200, await this.previewPromotionAlert(decodeURIComponent(segments[2])))
        return
      }
      if (segments[0] === 'promotion' && segments[1] === 'alerts' && segments.length === 4 && method === 'POST' && segments[3] === 'approve') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.approvePromotionAlert(decodeURIComponent(segments[2]), body || {}))
        return
      }
      if (method === 'POST' && rest === 'capability/backup/verify') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.verifyDataBackup(body || {}))
        return
      }
      if (method === 'GET' && rest === 'capability/observability') {
        sendJson(res, 200, await this.observabilitySummary())
        return
      }
      if (method === 'GET' && rest === 'capability/backup/list') {
        sendJson(res, 200, await this.listDataBackups())
        return
      }
      if (method === 'POST' && rest === 'capability/backup') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.createDataBackup(body || {}))
        return
      }
      if (method === 'GET' && rest === 'capability/alerts') {
        sendJson(res, 200, { alerts: await this.listAlerts(100) })
        return
      }
      if (method === 'GET' && rest === 'capability/test-store-policy') {
        sendJson(res, 200, this.testStorePolicy())
        return
      }
      if (method === 'POST' && rest === 'capability/alerts/ack-all') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.acknowledgeAllAlerts(body || {}))
        return
      }
      if (segments[0] === 'capability' && segments[1] === 'alerts' && segments.length === 4 && segments[3] === 'ack' && method === 'POST') {
        sendJson(res, 200, { alert: await this.acknowledgeAlert(decodeURIComponent(segments[2])) })
        return
      }
      if (method === 'GET' && rest === 'capability/audit') {
        sendJson(res, 200, await this.dailyAudit())
        return
      }
      if (method === 'POST' && rest === 'config/migrate') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.migrateDataDir(body || {}))
        return
      }
      if (method === 'GET' && rest === 'batch/error-codes') {
        sendJson(res, 200, this.errorCodeCatalog())
        return
      }
      if (method === 'GET' && rest === 'batch/tasks') {
        sendJson(res, 200, { batches: [...this.batchTasks.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50).map(batch => this.batchView(batch)) })
        return
      }
      if (method === 'POST' && rest === 'batch/tasks') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { batch: await this.startBatch(body || {}) })
        return
      }
      if (segments[0] === 'batch' && segments[1] === 'tasks' && segments.length === 3 && method === 'GET') {
        const batch = this.batchTasks.get(decodeURIComponent(segments[2]))
        if (!batch) throw new UserError('批处理任务不存在')
        sendJson(res, 200, { batch: this.batchView(batch) })
        return
      }
      if (segments[0] === 'batch' && segments[1] === 'tasks' && segments.length === 4 && segments[3] === 'recover' && method === 'POST') {
        sendJson(res, 200, await this.recoverBatch(decodeURIComponent(segments[2])))
        return
      }
      if (segments[0] === 'batch' && segments[1] === 'tasks' && segments.length === 4 && segments[3] === 'cancel' && method === 'POST') {
        sendJson(res, 200, { batch: await this.cancelBatch(decodeURIComponent(segments[2])) })
        return
      }
      if (segments[0] === 'batch' && segments[1] === 'tasks' && segments.length === 4 && segments[3] === 'auto-retry' && method === 'POST') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.autoRetryBatch(decodeURIComponent(segments[2]), body || {}))
        return
      }
      if (segments[0] === 'batch' && segments[1] === 'tasks' && segments.length === 4 && segments[3] === 'export' && method === 'GET') {
        const csv = await this.exportBatchCsv(decodeURIComponent(segments[2]))
        res.statusCode = 200
        res.setHeader('content-type', 'text/csv; charset=utf-8')
        res.setHeader('content-disposition', 'attachment; filename="batch-' + decodeURIComponent(segments[2]) + '.csv"')
        res.end(csv)
        return
      }
      if (method === 'POST' && rest === 'bridge/cost-snapshot') {
        const body = await readJsonBody(req)
        const result = await this.bridgeCostAggregate({ ...body, full: true, refresh: true })
        sendJson(res, 200, { ok: true, cache: result.cache, aggregate: result })
        return
      }
      if (method === 'POST' && rest === 'bridge/cost-aggregate') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.bridgeCostAggregate(body || {}))
        return
      }
      if (method === 'GET' && rest === 'bridge/registry') {
        const registry = await this.loadBridgeRegistry()
        sendJson(res, 200, { registry })
        return
      }
      if (method === 'POST' && rest === 'bridge/registry') {
        const body = await readJsonBody(req)
        const registry = await this.saveBridgeRegistry(body || {})
        sendJson(res, 200, { registry })
        return
      }
      if (method === 'POST' && rest === 'bridge/preflight') {
        const body = await readJsonBody(req)
        const result = await this.bridgePreflight(String(body?.storeId || ''), body?.orders || [])
        sendJson(res, 200, result)
        return
      }
      if (method === 'POST' && rest === 'erp/sales-ingest/preview') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.erpSalesIngestPreview(body || {}))
        return
      }
      if (method === 'POST' && rest === 'erp/sales-ingest/apply') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.erpSalesIngestApply(body || {}))
        return
      }
      if (method === 'GET' && segments[0] === 'erp' && segments[1] === 'sales-ingest' && segments[2] === 'batches' && segments[4] === 'revoke-preview') {
        sendJson(res, 200, await this.erpSalesIngestRevokePreview(decodeURIComponent(segments[3]), {}))
        return
      }
      if (method === 'POST' && segments[0] === 'erp' && segments[1] === 'sales-ingest' && segments[2] === 'batches' && segments[4] === 'revoke') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.erpSalesIngestRevoke(decodeURIComponent(segments[3]), body || {}))
        return
      }
      if (method === 'POST' && rest === 'erp/write') {
        const body = await readJsonBody(req)
        const result = await this.erpWriteTool(String(body?.name || ''), body?.arguments || {})
        sendJson(res, 200, result)
        return
      }
      if (method === 'GET' && rest === 'erp/capabilities') {
        sendJson(res, 200, await this.erpCapabilityView())
        return
      }
      if (method === 'POST' && rest === 'erp/capabilities/refresh') {
        sendJson(res, 200, await this.refreshErpCapabilities())
        return
      }
      if (method === 'POST' && rest === 'warehouse/schedule/run') {
        sendJson(res, 200, { schedule: await this.runBridgeScheduleNow({ force: true }) })
        return
      }
      if (method === 'GET' && rest === 'warehouse/schedule') {
        sendJson(res, 200, { schedule: this.bridgeSchedule || await this.loadBridgeSchedule() || {} })
        return
      }
      if (method === 'POST' && rest === 'warehouse/schedule') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { schedule: await this.saveBridgeSchedule(body || {}) })
        return
      }
      if (method === 'GET' && rest === 'reconciliation/reports') {
        sendJson(res, 200, { reports: await this.listReconcileReports() })
        return
      }
      if (segments[0] === 'reconciliation' && segments[1] === 'reports' && segments.length === 3 && method === 'GET') {
        sendJson(res, 200, await this.readReconcileReport(decodeURIComponent(segments[2])))
        return
      }
      if (method === 'GET' && rest === 'warehouse/jobs') {
        sendJson(res, 200, { jobs: this.listSyncJobs().map(job => this.syncJobView(job)) })
        return
      }
      if (method === 'POST' && rest === 'warehouse/sync') {
        const body = await readJsonBody(req)
        const job = await this.startSyncJob(body || {})
        sendJson(res, 200, { job })
        return
      }
      if (segments[0] === 'warehouse' && segments[1] === 'jobs' && segments.length === 4 && segments[3] === 'cancel' && method === 'POST') {
        const job = this.cancelSyncJob(decodeURIComponent(segments[2]))
        sendJson(res, 200, { job })
        return
      }
      if (segments[0] === 'warehouse' && segments[1] === 'jobs' && segments.length === 4 && segments[3] === 'retry-month' && method === 'POST') {
        const body = await readJsonBody(req)
        const job = await this.retrySyncMonth(decodeURIComponent(segments[2]), String(body?.month || ''))
        sendJson(res, 200, { job })
        return
      }
      if (method === 'POST' && rest === 'erp/credentials/rotate') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.rotateErpAgent(body || {}))
        return
      }
      if (method === 'POST' && rest === 'erp/credentials/revoke') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.revokeErpAgent(body || {}))
        return
      }
      if (method === 'POST' && rest === 'erp/credentials/issue-key') {
        const body = await readJsonBody(req)
        sendJson(res, 200, await this.issueErpKey(body || {}))
        return
      }
      if (method === 'POST' && rest === 'reconciliation/run') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: await this.startReconcileJob(body || {}) })
        return
      }
      if (method === 'POST' && rest === 'erp/config') {
        const body = await readJsonBody(req)
        const tenantId = String(body?.tenantId || url.searchParams.get('tenantId') || '')
        const config = await this.saveErpConfig(body || {}, tenantId)
        const status = await this.erpStatusView(false, config.tenantId || config.id)
        sendJson(res, 200, { config, status })
        return
      }
      if (method === 'POST' && rest === 'erp/test') {
        const status = await this.testErpConnection(url.searchParams.get('tenantId') || '')
        sendJson(res, 200, { status })
        return
      }
      if (method === 'POST' && rest === 'erp/discover') {
        const body = await readJsonBody(req)
        const result = await this.erpDiscover(String(body?.keyword || ''), body?.includeWrites === true)
        sendJson(res, 200, result)
        return
      }
      if (method === 'POST' && rest === 'erp/read') {
        const body = await readJsonBody(req)
        const result = await this.erpReadTool(String(body?.name || ''), body?.arguments || {}, String(body?.tenantId || ''))
        sendJson(res, 200, result)
        return
      }
      if (method === 'GET' && rest === 'browser') {
        sendJson(res, 200, this.browserInfo())
        return
      }
      if (method === 'GET' && rest === 'platform-id-pages') {
        sendJson(res, 200, { pages: this.listPlatformIdPages() })
        return
      }
      if (method === 'GET' && rest === 'recipes') {
        sendJson(res, 200, { recipes: this.effectiveRecipes() })
        return
      }
      if (segments[0] === 'recipes' && segments.length === 2 && method === 'PUT') {
        const platform = decodeURIComponent(segments[1])
        const body = await readJsonBody(req)
        const result = await this.savePlatformRecipes(platform, body)
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'export-templates' && method === 'GET') {
        const templates = await this.loadExportTemplates()
        sendJson(res, 200, { templates, count: templates.length })
        return
      }
      if (segments[0] === 'export-templates' && method === 'PUT') {
        const body = await readJsonBody(req)
        const templates = await this.saveExportTemplates(body?.templates)
        sendJson(res, 200, { templates, count: templates.length })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'export-tasks' && method === 'GET') {
        const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 20))
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
        const format = url.searchParams.get('format') === 'json' ? 'json' : url.searchParams.get('format') === 'csv' ? 'csv' : ''
        const level = url.searchParams.get('level') === 'sku' ? 'sku' : url.searchParams.get('level') === 'group' ? 'group' : ''
        const keyword = String(url.searchParams.get('keyword') || '').trim().toLowerCase()
        const from = Number(url.searchParams.get('from')) || 0
        const to = Number(url.searchParams.get('to')) || 0
        const tasks = await this.loadExportTasks()
        const filtered = tasks.filter(task => {
          if (format && task.format !== format) return false
          if (level && task.level !== level) return false
          if (from && Number(task.at) < from) return false
          if (to && Number(task.at) > to) return false
          if (keyword) {
            const haystack = [
              task.filename || '',
              task.keyword || '',
              task.category || '',
              task.storeId || '',
              task.level || '',
              task.format || '',
              Array.isArray(task.fields) ? task.fields.join(' ') : '',
              task.scope && task.scope.platform ? task.scope.platform : '',
              task.scope && task.scope.physicalStoreId ? task.scope.physicalStoreId : '',
            ].join(' ').toLowerCase()
            if (!haystack.includes(keyword)) return false
          }
          return true
        })
        const page = filtered.slice(offset, offset + limit)
        sendJson(res, 200, {
          tasks: page,
          count: filtered.length,
          total: filtered.length,
          offset,
          hasMore: offset + page.length < filtered.length,
          nextOffset: offset + page.length,
        })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'export-tasks' && method === 'DELETE') {
        await this.clearExportTasks()
        sendJson(res, 200, { ok: true })
        return
      }
      if (segments[0] === 'analytics' && segments[1] === 'stores' && method === 'GET') {
        const analytics = await this.storeAnalytics()
        sendJson(res, 200, analytics)
        return
      }
      if (segments[0] === 'traffic' && segments[1] === 'schedule' && segments.length === 2 && method === 'GET') {
        const schedule = await this.loadTrafficSchedule()
        sendJson(res, 200, { schedule })
        return
      }
      if (segments[0] === 'traffic' && segments[1] === 'schedule' && segments.length === 2 && method === 'PUT') {
        const body = await readJsonBody(req)
        const schedule = await this.saveTrafficSchedule(body)
        sendJson(res, 200, { schedule })
        return
      }
      if (segments[0] === 'traffic' && segments[1] === 'schedule' && segments[2] === 'run' && method === 'POST') {
        const result = await this.runScheduledTraffic(true)
        sendJson(res, 200, { ...result, analytics: await this.storeAnalytics() })
        return
      }
      if (segments[0] === 'traffic' && segments[1] === 'sync' && segments.length === 2 && method === 'POST') {
        const result = await this.syncAllTraffic()
        const analytics = await this.storeAnalytics()
        sendJson(res, 200, { ...result, analytics })
        return
      }
      if (segments[0] === 'stores' && segments.length === 4 && segments[2] === 'traffic' && segments[3] === 'history' && method === 'GET') {
        const id = decodeURIComponent(segments[1])
        const history = await this.readTrafficHistory(id, Number(url.searchParams.get('limit')) || 30)
        sendJson(res, 200, { storeId: id, history })
        return
      }
      if (segments[0] === 'stores' && segments.length === 4 && segments[2] === 'traffic' && segments[3] === 'sync' && method === 'POST') {
        const id = decodeURIComponent(segments[1])
        const traffic = await this.syncStoreTraffic(id)
        sendJson(res, 200, { traffic })
        return
      }
      if (segments[0] === 'stores' && segments.length === 3 && segments[2] === 'snapshot' && method === 'GET') {
        const buffer = await this.loadStoreSnapshot(decodeURIComponent(segments[1]))
        if (!buffer) { res.statusCode = 404; res.end('no snapshot'); return }
        res.statusCode = 200
        res.setHeader('Content-Type', 'image/jpeg')
        res.setHeader('Cache-Control', 'no-cache, max-age=0')
        res.end(buffer)
        return
      }
      if (segments[0] === 'stores' && segments.length === 3 && segments[2] === 'traffic' && method === 'GET') {
        const id = decodeURIComponent(segments[1])
        const traffic = await this.loadStoreTraffic(id)
        sendJson(res, 200, { traffic })
        return
      }
      if (segments[0] === 'stores' && segments.length === 4 && segments[2] === 'product-tags' && segments[3] === 'list' && method === 'GET') {
        const id = decodeURIComponent(segments[1])
        const tags = await this.readStoreProductTags(id)
        sendJson(res, 200, { tags })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'approvals' && segments.length === 2 && method === 'GET') {
        const approvals = await this.expireProductApprovals()
        const status = url.searchParams.get('status') || ''
        const filtered = status ? approvals.filter(item => item.status === status) : approvals
        sendJson(res, 200, { approvals: filtered, count: filtered.length })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'approvals' && segments.length === 2 && method === 'POST') {
        const body = await readJsonBody(req)
        const approval = await this.createProductApproval(body?.action, body?.value, body?.items, { mode: body?.mode })
        sendJson(res, 200, { approval })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'approvals' && segments[3] === 'approve' && method === 'POST') {
        const result = await this.approveProductApproval(decodeURIComponent(segments[2]))
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'products' && segments[1] === 'approvals' && segments[3] === 'reject' && method === 'POST') {
        const result = await this.rejectProductApproval(decodeURIComponent(segments[2]))
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'products' && segments[1] === 'write-logs' && segments.length === 2 && method === 'GET') {
        const logs = await this.loadProductWriteLogs()
        sendJson(res, 200, { logs, count: logs.length })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'write-logs' && segments[3] === 'rollback' && method === 'POST') {
        const result = await this.rollbackProductWrite(decodeURIComponent(segments[2]))
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'stores' && segments.length === 5 && segments[2] === 'products' && segments[4] === 'inspect' && method === 'GET') {
        const id = decodeURIComponent(segments[1])
        const spuId = decodeURIComponent(segments[3])
        const inspection = await this.inspectProductTags(id, spuId)
        sendJson(res, 200, { inspection })
        return
      }
      if (segments[0] === 'stores' && segments.length === 5 && segments[2] === 'products' && segments[4] === 'attributes' && method === 'GET') {
        const id = decodeURIComponent(segments[1])
        const spuId = decodeURIComponent(segments[3])
        const options = await this.readProductAttributeOptions(id, spuId)
        sendJson(res, 200, { options })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'attributes' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.batchUpdateAttributes(body?.items, body?.attributes)
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'stores' && segments.length === 5 && segments[2] === 'products' && segments[4] === 'verify-tag' && method === 'POST') {
        const id = decodeURIComponent(segments[1])
        const spuId = decodeURIComponent(segments[3])
        const verification = await this.verifyTagIdempotency(id, spuId)
        sendJson(res, 200, { verification })
        return
      }
      if (segments[0] === 'stores' && segments.length === 5 && segments[2] === 'products' && segments[4] === 'verify-attributes' && method === 'POST') {
        const id = decodeURIComponent(segments[1])
        const spuId = decodeURIComponent(segments[3])
        const verification = await this.verifyAttributeIdempotency(id, spuId)
        sendJson(res, 200, { verification })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'workbench' && method === 'GET') {
        const workbench = await this.productWorkbench({
          storeId: url.searchParams.get('storeId') || '',
          keyword: url.searchParams.get('keyword') || '',
          category: url.searchParams.get('category') || '',
          status: url.searchParams.get('status') || '',
          stockStatus: url.searchParams.get('stockStatus') || '',
          minPrice: url.searchParams.get('minPrice') || '',
          maxPrice: url.searchParams.get('maxPrice') || '',
          offset: url.searchParams.get('offset') || 0,
          limit: url.searchParams.get('limit') || 50,
        })
        sendJson(res, 200, { workbench })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'batch' && method === 'POST') {
        const body = await readJsonBody(req)
        const result = await this.batchProductWrite(body?.action, body?.value, body?.items, { mode: body?.mode })
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'products' && segments[1] === 'aggregate' && segments.length === 2 && method === 'GET') {
        const aggregate = await this.aggregateProducts(this.productScopeOptions(url.searchParams))
        sendJson(res, 200, { aggregate })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'export' && segments.length === 2 && method === 'GET') {
        const format = url.searchParams.get('format') === 'json' ? 'json' : 'csv'
        const level = url.searchParams.get('level') === 'sku' ? 'sku' : 'group'
        const settings = {
          fields: String(url.searchParams.get('fields') || '').split(',').map(value => value.trim()).filter(Boolean),
          keyword: url.searchParams.get('keyword') || '',
          category: url.searchParams.get('category') || '',
          storeId: url.searchParams.get('storeId') || '',
        }
        const scopeOptions = this.productScopeOptions(url.searchParams)
        const result = await this.exportProductMaster(format, scopeOptions, level, settings)
        await this.recordExportTask({
          at: now(),
          format,
          level,
          scope: scopeOptions,
          fields: settings.fields,
          keyword: settings.keyword,
          category: settings.category,
          storeId: settings.storeId,
          filename: result.filename,
          bytes: Buffer.byteLength(result.body, 'utf8'),
          rows: result.rowCount || 0,
        })
        res.writeHead(200, {
          'content-type': result.contentType,
          'content-disposition': `attachment; filename="${result.filename}"`,
          'cache-control': 'no-store',
        })
        res.end(result.body)
        return
      }
      if (segments[0] === 'products' && segments[1] === 'similar' && segments.length === 2 && method === 'GET') {
        const result = await this.similarProductGroups(String(url.searchParams.get('key') || ''), Number(url.searchParams.get('limit')) || 8, this.productScopeOptions(url.searchParams))
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'products' && segments[1] === 'suggestions' && segments.length === 2 && method === 'GET') {
        const result = await this.productMergeSuggestions(Number(url.searchParams.get('threshold')) || 0.55, Number(url.searchParams.get('limit')) || 30, this.productScopeOptions(url.searchParams))
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'products' && segments[1] === 'aliases' && method === 'GET') {
        const aliases = await this.loadProductAliases()
        sendJson(res, 200, { aliases: Object.entries(aliases).map(([from, to]) => ({ from, to })), count: Object.keys(aliases).length })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'aliases' && method === 'POST') {
        const body = await readJsonBody(req)
        await this.setProductAlias(body?.fromKey, body?.toKey)
        const aggregate = await this.aggregateProducts(this.productScopeOptions(body))
        sendJson(res, 200, { aggregate })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'aliases' && segments.length === 3 && method === 'DELETE') {
        await this.removeProductAlias(decodeURIComponent(segments[2]))
        const aggregate = await this.aggregateProducts(this.productScopeOptions(url.searchParams))
        sendJson(res, 200, { aggregate })
        return
      }
      if (segments[0] === 'products' && segments[1] === 'sync' && segments.length === 2 && method === 'POST') {
        const result = await this.syncAllProducts()
        sendJson(res, 200, result)
        return
      }
      if (segments[0] === 'aggregate' && segments[1] === 'history' && segments.length === 2 && method === 'GET') {
        const days = Number(url.searchParams.get('days')) || 7
        const aggregate = await this.aggregateCollectionHistory(days, {
          scope: url.searchParams.get('scope') || 'all',
          platform: url.searchParams.get('platform') || '',
          physicalStoreId: url.searchParams.get('physicalStoreId') || '',
        })
        sendJson(res, 200, { aggregate })
        return
      }
      if (segments[0] === 'physical-stores' && segments.length === 1) {
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const store = await this.createPhysicalStore(body)
          sendJson(res, 200, { store })
          return
        }
        if (method === 'GET') {
          sendJson(res, 200, { stores: this.listPhysicalStores() })
          return
        }
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      if (segments[0] === 'physical-stores' && segments.length === 2) {
        const id = decodeURIComponent(segments[1])
        if (method === 'PATCH' || method === 'PUT') {
          const body = await readJsonBody(req)
          const store = await this.updatePhysicalStore(id, body)
          sendJson(res, 200, { store })
          return
        }
        if (method === 'DELETE') {
          const result = await this.deletePhysicalStore(id)
          sendJson(res, 200, result)
          return
        }
        if (method === 'GET') {
          sendJson(res, 200, { store: this.physicalStoreView(this.findPhysicalStore(id)) })
          return
        }
      }
      if (segments[0] === 'stores' && segments.length === 1) {
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const store = await this.createStore(body)
          sendJson(res, 200, { store })
          return
        }
        if (method === 'GET') {
          sendJson(res, 200, { stores: this.listStores() })
          return
        }
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      if (segments[0] === 'stores' && segments.length >= 2) {
        const id = decodeURIComponent(segments[1])
        const action = segments[2] || ''
        if (segments.length === 2) {
          if (method === 'PATCH' || method === 'PUT') {
            const body = await readJsonBody(req)
            const store = await this.updateStore(id, body)
            sendJson(res, 200, { store })
            return
          }
          if (method === 'DELETE') {
            const result = await this.deleteStore(id)
            sendJson(res, 200, result)
            return
          }
          if (method === 'GET') {
            sendJson(res, 200, { store: this.storeView(this.findStore(id)) })
            return
          }
        }
        if (segments.length === 3 && method === 'GET' && action === 'frame') {
          if (!this.stores.some(store => store.id === id)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' })
            res.end()
            return
          }
          const frame = this.snapshot(id)
          if (!frame) {
            res.writeHead(204, { 'Cache-Control': 'no-store' })
            res.end()
            return
          }
          res.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': String(frame.length),
            'Cache-Control': 'no-store',
          })
          res.end(frame)
          return
        }
        if (segments.length === 4 && method === 'GET' && action === 'collection' && segments[3] === 'latest') {
          const snapshot = await this.readCollectionSnapshot(id)
          if (!snapshot) {
            sendJson(res, 404, { error: '暂无采集记录' })
            return
          }
          sendJson(res, 200, { collection: snapshot })
          return
        }
        if (segments.length === 4 && method === 'GET' && action === 'collection' && segments[3] === 'history') {
          const limit = Number(url.searchParams.get('limit')) || 20
          const history = await this.readCollectionHistory(id, limit)
          sendJson(res, 200, { history })
          return
        }
        if (segments.length === 4 && method === 'GET' && action === 'collection' && segments[3] === 'diff') {
          const diff = await this.readCollectionDiff(id)
          sendJson(res, 200, diff)
          return
        }
        if (segments.length === 3 && method === 'PATCH' && action === 'schedule') {
          const body = await readJsonBody(req)
          const store = await this.setStoreSchedule(id, body)
          sendJson(res, 200, { store })
          return
        }
        if (segments.length === 3 && method === 'GET' && action === 'collection') {
          const snapshot = await this.readCollectionSnapshot(id)
          if (!snapshot) {
            sendJson(res, 404, { error: '暂无采集记录' })
            return
          }
          sendJson(res, 200, { collection: snapshot })
          return
        }
        if (segments.length === 4 && segments[2] === 'im-media' && method === 'GET') {
          const file = decodeURIComponent(segments[3] || '')
          if (!/^[a-f0-9]{24}\.(jpg|png|webp|gif)$/.test(file)) throw new UserError('图片文件名非法')
          const absolute = path.join(this.imMediaDir, sanitizeCredentialId(id), file)
          let buffer
          try {
            buffer = await fsp.readFile(absolute)
          } catch {
            sendJson(res, 404, { error: '图片不存在' })
            return
          }
          const type = file.endsWith('.png') ? 'image/png' : file.endsWith('.webp') ? 'image/webp' : file.endsWith('.gif') ? 'image/gif' : 'image/jpeg'
          res.writeHead(200, {
            'content-type': type,
            'content-length': buffer.length,
            'cache-control': 'private, max-age=3600',
            'x-content-type-options': 'nosniff',
            ...(url.searchParams.get('download') === '1'
              ? { 'content-disposition': `attachment; filename="${file}"` }
              : {}),
          })
          res.end(buffer)
          return
        }
        if (segments.length === 3 && action === 'im-events' && method === 'GET') {
          const session = this.sessionFor(id)
          const direction = url.searchParams.get('direction')
          const allowed = direction === 'customer' || direction === 'merchant' ? direction : ''
          const events = (Array.isArray(session.imEvents) ? session.imEvents : [])
            .filter(event => !allowed || event.direction === allowed)
            .slice(-Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 20)))
          sendJson(res, 200, { events })
          return
        }
        if (segments.length === 3 && action === 'im-images' && method === 'GET') {
          const archive = await this.loadImArchive(id)
          const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 200))
          const direction = url.searchParams.get('direction')
          const allowed = direction === 'customer' || direction === 'merchant' ? direction : ''
          const dialogId = Number(url.searchParams.get('dialogId')) || 0
          const images = []
          for (const message of archive.messages) {
            if (allowed && message.direction !== allowed) continue
            if (dialogId && Number(message.dialogId) !== dialogId) continue
            for (const image of Array.isArray(message.images) ? message.images : []) {
              if (!image || !image.file) continue
              images.push({
                ...image,
                at: message.at,
                direction: message.direction,
                nickname: message.nickname || '',
                dialogId: message.dialogId || 0,
                text: message.text || '',
              })
            }
          }
          sendJson(res, 200, { images: images.sort((a, b) => Number(b.at) - Number(a.at)).slice(0, limit), count: images.length, dialogId })
          return
        }
        if (segments.length === 4 && segments[2] === 'im-images' && segments[3] === 'export' && method === 'GET') {
          const archive = await this.loadImArchive(id)
          const direction = url.searchParams.get('direction')
          const allowed = direction === 'customer' || direction === 'merchant' ? direction : ''
          const dialogId = Number(url.searchParams.get('dialogId')) || 0
          const images = []
          for (const message of archive.messages) {
            if (allowed && message.direction !== allowed) continue
            if (dialogId && Number(message.dialogId) !== dialogId) continue
            for (const image of Array.isArray(message.images) ? message.images : []) {
              if (!image || !image.file) continue
              images.push({
                ...image,
                at: message.at,
                direction: message.direction,
                nickname: message.nickname || '',
                dialogId: message.dialogId || 0,
                text: message.text || '',
              })
            }
          }
          const manifest = {
            storeId: id,
            exportedAt: new Date().toISOString(),
            direction: allowed || 'all',
            dialogId,
            count: images.length,
            images,
          }
          const filename = `im-images-${sanitizeCredentialId(id)}-${Date.now()}.json`
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': `attachment; filename="${filename}"`,
            'cache-control': 'no-store',
          })
          res.end(JSON.stringify(manifest, null, 2))
          return
        }
        if (segments.length === 3 && action === 'im-event-history' && method === 'GET') {
          const session = this.sessionFor(id)
          const direction = url.searchParams.get('direction')
          const allowed = direction === 'customer' || direction === 'merchant' ? direction : ''
          const events = (Array.isArray(session.imEvents) ? session.imEvents : [])
            .filter(event => !allowed || event.direction === allowed)
            .slice(-Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 20)))
          sendJson(res, 200, { events })
          return
        }
        if (segments.length === 3 && action === 'im-message-history' && (method === 'GET' || method === 'POST')) {
          const session = this.sessionFor(id)
          if (method === 'POST') {
            if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
            await session.collectImMessages()
          }
          const archive = await this.loadImArchive(id)
          const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get('limit')) || 200))
          const direction = url.searchParams.get('direction')
          const allowed = direction === 'customer' || direction === 'merchant' ? direction : ''
          const keyword = String(url.searchParams.get('keyword') || '').trim().toLowerCase()
          const dialogId = Number(url.searchParams.get('dialogId')) || 0
          const messages = archive.messages.filter(item => {
            if (allowed && item.direction !== allowed) return false
            if (dialogId && Number(item.dialogId) !== dialogId) return false
            if (keyword) {
              const haystack = `${item.text || ''} ${item.nickname || ''}`.toLowerCase()
              if (!haystack.includes(keyword)) return false
            }
            return true
          })
          const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
          const end = Math.max(0, messages.length - offset)
          const start = Math.max(0, end - limit)
          const page = messages.slice(start, end)
          sendJson(res, 200, {
            history: {
              storeId: id,
              updatedAt: archive.updatedAt,
              count: messages.length,
              total: archive.messages.length,
              direction: allowed || 'all',
              offset,
              hasMore: start > 0,
              nextOffset: offset + page.length,
              messages: page,
            },
          })
          return
        }
        if (segments.length === 3 && action === 'im-send' && method === 'POST') {
          const session = this.sessionFor(id)
          const body = await readJsonBody(req)
          const result = await session.sendImMessage(body?.text, { title: body?.title, dialogId: body?.dialogId })
          sendJson(res, 200, result)
          return
        }
        if (segments.length === 3 && action === 'im-messages' && (method === 'GET' || method === 'POST')) {
          const session = this.sessionFor(id)
          if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
          if (method === 'POST') await session.collectImMessages()
          const direction = url.searchParams.get('direction')
          const allowed = direction === 'customer' || direction === 'merchant' ? direction : ''
          const result = session.imMessages
          sendJson(res, 200, {
            messages: result
              ? {
                  ...result,
                  direction: allowed || 'all',
                  messages: (result.messages || []).filter(item => !allowed || item.direction === allowed),
                }
              : null,
          })
          return
        }
        if (segments.length === 3 && action === 'im-history' && method === 'GET') {
          const session = this.sessionFor(id)
          sendJson(res, 200, {
            history: Array.isArray(session.imHistory) ? session.imHistory : [],
            events: Array.isArray(session.imEvents) ? session.imEvents : [],
          })
          return
        }
        if (segments.length === 3 && action === 'im-summary' && (method === 'GET' || method === 'POST')) {
          const session = this.sessionFor(id)
          if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
          if (method === 'POST') await session.collectImSummary()
          sendJson(res, 200, { summary: session.imSummary })
          return
        }
        if (segments.length === 3 && segments[2] === 'session' && method === 'GET') {
          const session = this.sessionFor(id)
          if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
          let login = await session.inspectLogin(session.activeTarget)
          if (login && login.status === 'unknown' && /CDP 未连接|CDP 连接已关闭/.test(String(login.error || ''))) {
            await this.ensureSessionCdp(id)
            login = await session.inspectLogin(session.activeTarget)
          }
          sendJson(res, 200, { store: session.publicState(), login })
          return
        }
        if (segments.length === 3 && method === 'POST') {
          switch (action) {
            case 'start': {
              const store = await this.startStore(id)
              sendJson(res, 200, { store })
              return
            }
            case 'stop': {
              const store = await this.stopStore(id)
              sendJson(res, 200, { store })
              return
            }
            case 'reload': {
              const store = await this.reloadStore(id)
              sendJson(res, 200, { store })
              return
            }
            case 'back': {
              const store = await this.backStore(id)
              sendJson(res, 200, { store })
              return
            }
            case 'target': {
              const body = await readJsonBody(req)
              const target = body?.target === 'im' ? 'im' : 'main'
              const session = this.sessionFor(id)
              if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
              const store = await session.activateTarget(target)
              sendJson(res, 200, { store })
              return
            }
            case 'focus': {
              const body = await readJsonBody(req)
              const result = await this.focusStore(id, body?.target === 'im' ? 'im' : 'main', typeof body?.url === 'string' ? body.url : '')
              sendJson(res, 200, result)
              return
            }
            case 'session': {
              const session = this.sessionFor(id)
              if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
              const login = await session.inspectLogin(session.activeTarget)
              sendJson(res, 200, { store: session.publicState(), login })
              return
            }
            case 'im-event-filter': {
              const body = await readJsonBody(req)
              const store = await this.setImEventFilter(id, body?.direction)
              sendJson(res, 200, { store })
              return
            }
            case 'split': {
              const body = await readJsonBody(req)
              const session = this.sessionFor(id)
              if (session.state !== 'running') throw new UserError('店铺未运行，请先启动店铺')
              const store = await session.setSplit(body?.enabled === true)
              sendJson(res, 200, { store })
              return
            }
            case 'navigate': {
              const body = await readJsonBody(req)
              const store = await this.navigateStore(id, typeof body?.url === 'string' ? body.url : '')
              sendJson(res, 200, { store })
              return
            }
            case 'clear': {
              const store = await this.clearStore(id)
              sendJson(res, 200, { store })
              return
            }
            case 'autostart': {
              const store = await this.autostartStore(id)
              sendJson(res, 200, { store })
              return
            }
            case 'persist-login': {
              const result = await this.persistLogin(id)
              sendJson(res, 200, result)
              return
            }
            case 'remember-id-page': {
              const body = await readJsonBody(req)
              const result = await this.rememberPlatformIdPage(id, typeof body?.url === 'string' ? body.url : '')
              sendJson(res, 200, result)
              return
            }
            case 'capture-platform-id': {
              const result = await this.capturePlatformId(id)
              sendJson(res, 200, result)
              return
            }
            case 'clipboard-read': {
              const result = await this.readClipboard(id)
              sendJson(res, 200, result)
              return
            }
            case 'collect': {
              const body = await readJsonBody(req)
              const result = await this.collectStore(id, {
                pageIds: Array.isArray(body?.pageIds) ? body.pageIds : undefined,
                applyPlatformId: body?.applyPlatformId === true,
                captureNetwork: body?.captureNetwork === true,
              })
              sendJson(res, 200, result)
              return
            }
            case 'network-sniff': {
              const body = await readJsonBody(req)
              const result = await this.networkSniff(id, {
                url: typeof body?.url === 'string' ? body.url : undefined,
                pageId: typeof body?.pageId === 'string' ? body.pageId : undefined,
                waitMs: Number(body?.waitMs) || undefined,
                includeBody: body?.includeBody === true,
              })
              sendJson(res, 200, result)
              return
            }
            case 'secret': {
              const body = await readJsonBody(req)
              const result = await this.setStoreSecret(id, typeof body?.password === 'string' ? body.password : '')
              sendJson(res, 200, result)
              return
            }
            case 'fill': {
              const body = await readJsonBody(req)
              const result = await this.fillStore(id, typeof body?.field === 'string' ? body.field : '')
              sendJson(res, 200, result)
              return
            }
            default:
              sendJson(res, 404, { error: `unknown action: ${action}` })
              return
          }
        }
        if (segments.length === 3 && action === 'account') {
          if (method === 'PUT' || method === 'PATCH') {
            const body = await readJsonBody(req)
            const store = await this.setAccount(id, body)
            sendJson(res, 200, { store })
            return
          }
        }
        if (segments.length === 3 && method === 'DELETE' && action === 'secret') {
          const result = await this.clearStoreSecret(id)
          sendJson(res, 200, result)
          return
        }
      }
      sendJson(res, 404, { error: 'not found' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof UserError) {
        sendJson(res, 400, { error: message })
        return
      }
      log('http handler failed', error)
      try {
        sendJson(res, 500, { error: message })
      } catch {}
    }
  }

  handleUpgrade(req, socket, head) {
    try {
      this.metrics.upgrades += 1
      const origin = req.headers.origin
      // 桌面外壳页面的 Origin 是 dsh-app://app；它不满足 Host 头比较，但只有外壳能声明该 scheme。
      const shellOrigin = typeof origin === 'string' && origin.startsWith('dsh-app://')
      if ((!shellOrigin && !isSameOriginRequest(req)) || !isSameOriginWebSocket(req)) {
        this.metrics.upgradesRejected += 1
        socket.destroy()
        return
      }
      this.hub.handleUpgrade(req, socket, head)
    } catch (error) {
      log('upgrade failed', error)
      try {
        socket.destroy()
      } catch {}
    }
  }

  dispose() {
    this.disposed = true
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer)
      this.scheduleTimer = null
    }
    if (this.trafficScheduleTimer) {
      clearInterval(this.trafficScheduleTimer)
      this.trafficScheduleTimer = null
    }
    if (this.productPlanTimer) {
      clearInterval(this.productPlanTimer)
      this.productPlanTimer = null
    }
    if (this.productRuleTimer) {
      clearInterval(this.productRuleTimer)
      this.productRuleTimer = null
    }
    if (this.productAlertTimer) {
      clearInterval(this.productAlertTimer)
      this.productAlertTimer = null
    }
    if (this.promotionSnapshotTimer) {
      clearInterval(this.promotionSnapshotTimer)
      this.promotionSnapshotTimer = null
    }
    this.hub.dispose()
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    return Promise.all(sessions.map(session => session.dispose().catch(() => {}))).then(() => {
      try { this.productStore?.close() } catch {}
      try { this.modelTelemetry?.close() } catch {}
      try { this.uxTelemetry?.close() } catch {}
    })
  }
}

/** 浏览器同源请求校验：拒绝其它站点页面/第三方发起的请求，本机 CLI（无 Sec-Fetch-Site）放行。 */
function isSameOriginRequest(req) {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site.length > 0 && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      const parsed = new URL(origin)
      if (req.headers.host && parsed.host !== req.headers.host) return false
    } catch {
      return false
    }
  }
  return true
}

/** 浏览器发起 WebSocket 时必带 Origin；要求与 Host 一致，阻止其它站点页面连入。
 * 桌面外壳页面运行在 `dsh-app://app/`，其 Origin 允许（该 scheme 只有外壳能声明）。 */
function isSameOriginWebSocket(req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin.length === 0) return true
  if (origin === 'dsh-app://app' || origin.startsWith('dsh-app://')) return true
  try {
    const parsed = new URL(origin)
    return !req.headers.host || parsed.host === req.headers.host
  } catch {
    return false
  }
}

function defaultDataDir() {
  const profile = process.env.DSH_PROFILE_DIR
  const base = profile && profile.trim() ? profile : path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
  return path.join(base, 'merchant-browser-wall')
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function logicalPidOf(seq) {
  return `MW-${pad2(seq)}`
}

function colorFor(seed) {
  const palette = ['#e8543f', '#2f7cf6', '#18a058', '#f0a020', '#8b5cf6', '#0ea5b7', '#d946ef', '#64748b']
  return palette[Math.abs(Number(seed) || 0) % palette.length]
}

/** 渠道店铺登录管理器的账号资料（非敏感字段；密码永远只存在凭据服务或本地 secrets.json）。 */
function normalizeAliases(raw) {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean))].slice(0, 20)
}

function normalizeAccount(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const accountType = ['password', 'sms', 'qr', 'other'].includes(source.accountType) ? source.accountType : 'password'
  return {
    loginName: typeof source.loginName === 'string' ? source.loginName : '',
    accountType,
    phone: typeof source.phone === 'string' ? source.phone : '',
    shopNo: typeof source.shopNo === 'string' ? source.shopNo : '',
    remark: typeof source.remark === 'string' ? source.remark : '',
    updatedAt: Number(source.updatedAt) || 0,
  }
}

/** 发货物理门店：只有基础资料，渠道门店通过 physicalStoreId 可选挂载，二者可解耦。 */
function normalizePhysicalStore(raw, index) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const seq = Number.isInteger(source.seq) ? source.seq : index + 1
  return {
    id: typeof source.id === 'string' && source.id ? source.id : `ps-${String(seq).padStart(2, '0')}`,
    seq,
    name: typeof source.name === 'string' && source.name ? source.name : `物理门店 ${seq}`,
    address: typeof source.address === 'string' ? source.address : '',
    contact: typeof source.contact === 'string' ? source.contact : '',
    phone: typeof source.phone === 'string' ? source.phone : '',
    remark: typeof source.remark === 'string' ? source.remark : '',
    createdAt: Number(source.createdAt) || now(),
    updatedAt: Number(source.updatedAt) || 0,
  }
}

/** 平台级「门店ID采集页」配置：{ [platform]: { url, updatedAt } }，所有同平台账号共用。 */
/** 在页面内执行：递归同源 iframe 的 innerText，按配方字段正则提取第一个匹配。 */
function recipeExtract(recipe) {
  const blocks = []
  function collect(doc, label, depth) {
    if (!doc || depth > 4) return
    try {
      const text = doc.body ? doc.body.innerText : ''
      if (text) blocks.push({ label, text })
      const frames = doc.querySelectorAll('iframe')
      for (let i = 0; i < frames.length; i++) {
        try {
          if (frames[i].contentDocument) collect(frames[i].contentDocument, label + '>iframe', depth + 1)
        } catch (e) {}
      }
    } catch (e) {}
  }
  collect(document, 'page', 0)
  const out = { finalUrl: location.href, fields: [] }
  const fields = Array.isArray(recipe && recipe.fields) ? recipe.fields : []
  for (const field of fields) {
    let hit = null
    for (const block of blocks) {
      for (const pattern of field.patterns || []) {
        let re
        try {
          re = new RegExp(pattern, 'm')
        } catch (e) {
          continue
        }
        const match = re.exec(block.text)
        if (match) {
          hit = {
            value: String(match[1] !== undefined ? match[1] : match[0]).trim(),
            raw: String(match[0]).replace(/\s+/g, ' ').slice(0, 200),
            source: block.label,
          }
          break
        }
      }
      if (hit) break
    }
    out.fields.push({
      key: field.key,
      label: field.label || field.key,
      value: hit ? hit.value : '',
      raw: hit ? hit.raw : '',
      source: hit ? hit.source : '',
    })
  }
  return out
}

function buildRecipeExtractScript(recipe) {
  return `(${recipeExtract.toString()})(${JSON.stringify(recipe)})`
}

/** 页面内按 itemSelector 抓列表项（DOM 列表）；字段支持 selector/attr/pattern。 */
function recipeExtractList(spec) {
  const items = Array.from(document.querySelectorAll(spec.itemSelector || '')).slice(0, 500)
  return items.map(item => {
    const out = {}
    for (const field of spec.fields || []) {
      let value = ''
      if (field.selector) {
        const el = item.querySelector(field.selector)
        if (el) value = field.attr ? (el.getAttribute(field.attr) || '') : (el.innerText || el.textContent || '')
      } else {
        value = item.innerText || item.textContent || ''
      }
      if (field.pattern) {
        try {
          const match = new RegExp(field.pattern, 'm').exec(String(value))
          value = match ? String(match[1] !== undefined ? match[1] : match[0]) : ''
        } catch {
          value = ''
        }
      }
      out[field.key] = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
    }
    return out
  })
}

function buildListExtractScript(spec) {
  return `(${recipeExtractList.toString()})(${JSON.stringify(spec)})`
}

/** 生成「点击一个可见元素」的页面脚本：支持 selector 或 text/contains，递归同源 iframe。 */
function buildClickStepScript(step) {
  const selector = typeof step.selector === 'string' ? step.selector : ''
  const text = typeof step.text === 'string' ? step.text : ''
  const contains = typeof step.contains === 'string' ? step.contains : ''
  return `(function () {
    function visible(el) {
      if (!el) return false;
      try {
        var rects = el.getClientRects();
        if (!rects || rects.length === 0) return false;
        var style = window.getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      } catch (e) { return false; }
    }
    function find(doc, depth) {
      if (!doc || depth > 4) return null;
      try {
        if (${JSON.stringify(selector)} !== '') {
          var bySelector = doc.querySelector(${JSON.stringify(selector)});
          if (visible(bySelector)) return bySelector;
        }
        var wantText = ${JSON.stringify(text)};
        var wantContains = ${JSON.stringify(contains)};
        if (wantText !== '' || wantContains !== '') {
          var els = doc.querySelectorAll('button,a,div,span,li,label');
          for (var i = 0; i < els.length; i++) {
            var el = els[i];
            if (!visible(el)) continue;
            var t = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
            if (!t) continue;
            if (wantText !== '' && t === wantText) return el;
            if (wantContains !== '' && t.indexOf(wantContains) >= 0) return el;
          }
        }
        var frames = doc.querySelectorAll('iframe');
        for (var j = 0; j < frames.length; j++) {
          try {
            var nested = frames[j].contentDocument && find(frames[j].contentDocument, depth + 1);
            if (nested) return nested;
          } catch (e) {}
        }
      } catch (e) {}
      return null;
    }
    var el = find(document, 0);
    if (!el) return { ok: false };
    try {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.matches(':disabled')) {
        return { ok: false, reason: 'disabled' };
      }
    } catch (e) {}
    el.click();
    return { ok: true, text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80) };
  })()`
}

function safeRegexTest(pattern, value) {
  try {
    return new RegExp(pattern).test(value)
  } catch {
    return false
  }
}

function getByPath(value, dotPath) {
  let current = value
  for (const part of String(dotPath).split('.')) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      if (part === 'length') return current.length
      const index = Number(part)
      current = Number.isInteger(index) ? current[index] : undefined
    } else {
      current = current[part]
    }
  }
  return current
}

function extractFromNetworkBodies(field, bodies) {
  for (const body of bodies) {
    if (field.urlPattern && !safeRegexTest(field.urlPattern, body.url)) continue
    if (field.path) {
      const value = getByPath(body.json, field.path)
      if (value !== undefined && value !== null && value !== '') {
        return { value: String(value), raw: field.path, source: 'network:' + body.url }
      }
    }
    for (const pattern of field.patterns || []) {
      try {
        const match = new RegExp(pattern).exec(body.text || '')
        if (match) {
          return {
            value: String(match[1] !== undefined ? match[1] : match[0]).trim(),
            raw: String(match[0]).slice(0, 200),
            source: 'network:' + body.url,
          }
        }
      } catch {}
    }
  }
  return null
}

function upsertFieldResult(fields, field, hit) {
  const next = {
    key: field.key,
    label: field.label || field.key,
    value: hit ? hit.value : '',
    raw: hit ? hit.raw : '',
    source: hit ? hit.source : '',
  }
  const index = fields.findIndex(item => item.key === field.key)
  if (index >= 0) fields[index] = next
  else fields.push(next)
}

/** 商品名归一化：去掉标点与常见营销词，供相似度/别名归并使用。 */
function foldProductText(value, compact = false) {
  let text = String(value || '').toLowerCase()
  text = text.replace(/[【】\[\]]/g, ' ')
  text = text.replace(/[\s\-_/\\|,，。.!！?？:：;；·•—~'"“”‘’()（）]+/g, '')
  if (compact) {
    text = text.replace(/(鲜花速递|同城配送|送女友|送闺蜜|送朋友|送爱人|送妈妈|送长辈|生日礼物|生日|表白|惊喜|花店|送花上门|花束|鲜花|预定|预订|当天|同城|配送|礼品|礼物|包邮)/g, '')
  }
  return text
}

function productBigrams(text) {
  const value = String(text || '')
  if (!value) return []
  if (value.length <= 1) return [value]
  const out = []
  for (let i = 0; i < value.length - 1; i += 1) out.push(value.slice(i, i + 2))
  return out
}

/** 轻量语义相似度：字符 bigram Dice + 去营销词后的 bigram Dice。 */
function productSimilarityScore(left, right) {
  const rawLeft = foldProductText(left)
  const rawRight = foldProductText(right)
  if (!rawLeft || !rawRight) return 0
  if (rawLeft === rawRight) return 1
  const dice = (a, b) => {
    const leftList = productBigrams(a)
    const rightList = productBigrams(b)
    if (leftList.length === 0 || rightList.length === 0) return 0
    const counts = new Map()
    for (const item of leftList) counts.set(item, (counts.get(item) || 0) + 1)
    let overlap = 0
    for (const item of rightList) {
      const count = counts.get(item) || 0
      if (count > 0) {
        overlap += 1
        counts.set(item, count - 1)
      }
    }
    return (2 * overlap) / (leftList.length + rightList.length)
  }
  const rawScore = dice(rawLeft, rawRight)
  const semanticScore = dice(foldProductText(left, true), foldProductText(right, true))
  return Math.min(1, rawScore * 0.35 + semanticScore * 0.65)
}

/** 每日流量快照调度配置。 */
function normalizeTrafficSchedule(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const time = typeof source.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(source.time) ? source.time : '08:30'
  return {
    enabled: source.enabled === true,
    time,
    lastRunDate: typeof source.lastRunDate === 'string' ? source.lastRunDate : '',
    lastRunAt: Number(source.lastRunAt) || 0,
    lastStatus: typeof source.lastStatus === 'string' ? source.lastStatus : '',
    lastError: typeof source.lastError === 'string' ? source.lastError : '',
  }
}

/** IM 提醒方向：all | customer | merchant（按店铺持久化）。 */
function normalizeImEventFilter(raw) {
  return raw === 'customer' || raw === 'merchant' ? raw : 'all'
}

/** 定时采集配置：enabled / intervalMinutes / 最近一次执行状态。 */
function normalizeSchedule(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const interval = Number(source.intervalMinutes)
  return {
    enabled: source.enabled === true,
    intervalMinutes: Number.isFinite(interval) ? Math.max(5, Math.min(1440, Math.round(interval))) : 60,
    lastRunAt: Number(source.lastRunAt) || 0,
    lastStatus: typeof source.lastStatus === 'string' ? source.lastStatus : '',
    lastError: typeof source.lastError === 'string' ? source.lastError : '',
  }
}

/** 用户自定义配方覆盖：只保留结构合法的页面/字段。 */
function normalizeRecipeOverrides(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [platform, recipe] of Object.entries(raw)) {
    const pages = Array.isArray(recipe?.pages)
      ? recipe.pages
          .filter(page => page && typeof page.id === 'string' && typeof page.url === 'string' && page.id)
          .map(page => ({
            id: page.id,
            name: typeof page.name === 'string' && page.name ? page.name : page.id,
            url: page.url,
            wait: page.wait && typeof page.wait === 'object'
              ? {
                  contains: typeof page.wait.contains === 'string' ? page.wait.contains : '',
                  timeoutMs: Number(page.wait.timeoutMs) || 20000,
                }
              : undefined,
            ...(Array.isArray(page.networkPatterns) && page.networkPatterns.length > 0
              ? { networkPatterns: page.networkPatterns.filter(p => typeof p === 'string') }
              : {}),
            ...(Array.isArray(page.steps) && page.steps.length > 0
              ? {
                  steps: page.steps
                    .filter(step => step && step.type === 'click')
                    .map(step => ({
                      type: 'click',
                      ...(typeof step.selector === 'string' ? { selector: step.selector } : {}),
                      ...(typeof step.text === 'string' ? { text: step.text } : {}),
                      ...(typeof step.contains === 'string' ? { contains: step.contains } : {}),
                      waitMs: Number(step.waitMs) || 900,
                    })),
                }
              : {}),
            ...(page.pagination && typeof page.pagination === 'object'
              ? {
                  pagination: {
                    maxPages: Math.max(1, Math.min(30, Number(page.pagination.maxPages) || 1)),
                    next: page.pagination.next && typeof page.pagination.next === 'object'
                      ? {
                          ...(typeof page.pagination.next.selector === 'string' ? { selector: page.pagination.next.selector } : {}),
                          ...(typeof page.pagination.next.text === 'string' ? { text: page.pagination.next.text } : {}),
                          ...(typeof page.pagination.next.contains === 'string' ? { contains: page.pagination.next.contains } : {}),
                          waitMs: Number(page.pagination.next.waitMs) || 1200,
                        }
                      : {},
                    ...(page.pagination.list && typeof page.pagination.list === 'object' && typeof page.pagination.list.itemSelector === 'string'
                      ? {
                          list: {
                            itemSelector: page.pagination.list.itemSelector,
                            dedupeKey: typeof page.pagination.list.dedupeKey === 'string' ? page.pagination.list.dedupeKey : '',
                            fields: Array.isArray(page.pagination.list.fields)
                              ? page.pagination.list.fields
                                  .filter(field => field && typeof field.key === 'string')
                                  .map(field => ({
                                    key: field.key,
                                    ...(typeof field.selector === 'string' ? { selector: field.selector } : {}),
                                    ...(typeof field.attr === 'string' ? { attr: field.attr } : {}),
                                    ...(typeof field.pattern === 'string' ? { pattern: field.pattern } : {}),
                                  }))
                              : [],
                          },
                        }
                      : {}),
                  },
                }
              : {}),
            fields: Array.isArray(page.fields)
              ? page.fields
                  .filter(field => field && typeof field.key === 'string' && field.key)
                  .map(field => ({
                    key: field.key,
                    label: typeof field.label === 'string' ? field.label : field.key,
                    layer: field.layer === 'network' ? 'network' : 'text',
                    ...(typeof field.urlPattern === 'string' ? { urlPattern: field.urlPattern } : {}),
                    ...(typeof field.path === 'string' ? { path: field.path } : {}),
                    patterns: Array.isArray(field.patterns) ? field.patterns.filter(p => typeof p === 'string') : [],
                  }))
              : [],
          }))
      : []
    if (pages.length > 0) out[platform] = { pages }
  }
  return out
}

function normalizePlatformIdPages(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [platform, page] of Object.entries(raw)) {
    if (!page || typeof page !== 'object' || typeof page.url !== 'string' || page.url === '') continue
    out[platform] = { url: page.url, updatedAt: Number(page.updatedAt) || 0 }
  }
  return out
}

function sendJson(res, status, payload) {
  try {
    const body = Buffer.from(JSON.stringify(payload), 'utf8')
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
    })
    res.end(body)
  } catch (error) {
    try {
      res.destroy()
    } catch {}
  }
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new UserError('请求体过大')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw new UserError('请求体不是合法 JSON')
  }
}

// 说明：WS 握手使用 Node 内置 crypto 的同步 SHA1（顶部已导入）。

