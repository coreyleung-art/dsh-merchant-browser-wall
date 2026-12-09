/**
 * 美团平台适配包：当前已实现能力的契约清单。
 *
 * 这里不执行页面操作，只声明：
 * - 能力是什么
 * - 目标类型是什么
 * - 风险/审批
 * - 正向写入后的验证
 * - 反向动作或补偿
 */

import { meituanGates } from './meituan-gates.js'

export const meituanManifest = {
  platform: 'meituan',
  version: '2026.11.08',
  updatedAt: '2026-11-08',
  gates: meituanGates,
  actions: [
    { id: 'store.start', name: '启动门店', kind: 'control', targetType: 'store', risk: 'low' },
    { id: 'store.stop', name: '停止门店', kind: 'control', targetType: 'store', risk: 'low' },
    { id: 'store.reload', name: '刷新页面', kind: 'control', targetType: 'store', risk: 'low' },
    { id: 'store.fill_login', name: '填充账号', kind: 'control', targetType: 'store', risk: 'medium' },

    { id: 'product.list', name: '商品列表', kind: 'read', targetType: 'store', risk: 'low', endpoint: '/reuse/sc/product/retail/r/searchListPageNew' },
    { id: 'product.detail', name: '商品详情', kind: 'read', targetType: 'spu', risk: 'low' },
    { id: 'product.tags', name: '店铺分类 TagTree', kind: 'read', targetType: 'store', risk: 'low', endpoint: '/reuse/sc/product/retail/r/tagList' },
    { id: 'product.tag.links', name: '商品-分类关联', kind: 'read', targetType: 'store', risk: 'low' },
    { id: 'category.tree', name: '平台商品类目树', kind: 'read', targetType: 'store', risk: 'low', endpoint: '/reuse/sc/product/uniapi/product/listCategoryByParentId' },
    { id: 'discount.list', name: '折扣活动列表', kind: 'read', targetType: 'store', risk: 'low' },
    { id: 'platform.fields', name: '平台字段字典', kind: 'read', targetType: 'store', risk: 'low' },

    {
      id: 'product.price.write', name: '改价', kind: 'write', targetType: 'sku', risk: 'medium',
      approval: 'optional', verify: 'product.price.read', inverse: 'product.price.restore', reversible: true,
    },
    {
      id: 'product.stock.write', name: '改库存', kind: 'write', targetType: 'sku', risk: 'medium',
      approval: 'optional', verify: 'product.stock.read', inverse: 'product.stock.restore', reversible: true,
    },
    {
      id: 'product.shelf.write', name: '上下架', kind: 'write', targetType: 'sku', risk: 'medium',
      approval: 'optional', verify: 'product.shelf.read', inverse: 'product.shelf.restore', reversible: true,
    },
    {
      id: 'product.tag.write', name: '加入/移出店铺分类', kind: 'write', targetType: 'spu', risk: 'medium',
      approval: 'required', verify: 'product.tags.read', inverse: 'product.tag.inverse', reversible: true,
      reversibleClass: 'reversible',
      gateIds: ['G-CAT-REMOVE-KEEP-ONE', 'G-WRITE-TEST-STORE'],
      endpoint: '/reuse/sc/product/retail/w/batchUpdateMultiTag',
    },
    {
      id: 'product.category.write', name: '修改平台类目', kind: 'write', targetType: 'spu', risk: 'high',
      approval: 'required', verify: 'product.category.read', inverse: 'product.category.restore', compensation: 'category-attribute-rebuild', reversible: false,
      reversibleClass: 'compensable',
      gateIds: ['G-WRITE-TEST-STORE'],
      endpoint: '/reuse/sc/product/uniapi/product/uniSaveOrUpdate',
    },
    {
      id: 'product.title.write', name: '修改标题', kind: 'write', targetType: 'spu', risk: 'high',
      approval: 'required', verify: 'product.title.read', irreversible: true,
    },
    {
      id: 'product.detail.write', name: '修改文字详情', kind: 'write', targetType: 'spu', risk: 'high',
      approval: 'required', verify: 'product.detail.read', irreversible: true,
    },
    {
      id: 'product.image.write', name: '修改主图', kind: 'write', targetType: 'spu', risk: 'high',
      approval: 'required', verify: 'product.image.read', irreversible: true,
    },
    {
      id: 'product.delete', name: '删除商品', kind: 'write', targetType: 'spu', risk: 'high',
      approval: 'required', verify: 'product.recycle.read', irreversible: true,
    },
    {
      id: 'category.create', name: '新增一级分类', kind: 'write', targetType: 'category', risk: 'high',
      approval: 'required', verify: 'category.list', inverse: 'category.delete', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-CAT-ROOT-LIMIT', 'G-WRITE-TEST-STORE'],
    },
    {
      id: 'category.createChild', name: '新增二级分类', kind: 'write', targetType: 'category', risk: 'high',
      approval: 'required', verify: 'category.list', inverse: 'category.delete', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-CAT-SUBTAGS-APPEND', 'G-WRITE-TEST-STORE'],
    },
    {
      id: 'category.rename', name: '分类改名', kind: 'write', targetType: 'category', risk: 'medium',
      approval: 'required', verify: 'category.list', inverse: 'category.rename', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-WRITE-TEST-STORE'],
    },
    {
      id: 'category.delete', name: '删除分类', kind: 'write', targetType: 'category', risk: 'high',
      approval: 'required', verify: 'category.list', inverse: 'category.create', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-CAT-DELETE-ZERO', 'G-CAT-EMPTY-OPERATIONAL', 'G-WRITE-TEST-STORE'],
    },
    {
      id: 'category.pin', name: '分类置顶', kind: 'write', targetType: 'category', risk: 'medium',
      approval: 'required', verify: 'category.list', inverse: 'category.pin', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-WRITE-TEST-STORE'],
    },
    {
      id: 'category.setLevel', name: '分类设级', kind: 'write', targetType: 'category', risk: 'high',
      approval: 'required', verify: 'category.list', inverse: 'category.setLevel', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-CAT-ROOT-LIMIT', 'G-WRITE-TEST-STORE'],
    },
    {
      id: 'category.sort', name: '分类排序', kind: 'write', targetType: 'category', risk: 'medium',
      approval: 'required', verify: 'category.list', inverse: 'category.sort', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-WRITE-TEST-STORE'],
    },
    {
      id: 'tag.save', name: '建/改分类', kind: 'write', targetType: 'tag', risk: 'high',
      approval: 'required', verify: 'product.tags.read', inverse: 'tag.delete', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-CAT-SUBTAGS-APPEND', 'G-CAT-ROOT-LIMIT', 'G-WRITE-TEST-STORE'],
    },
    {
      id: 'tag.delete', name: '删除分类', kind: 'write', targetType: 'tag', risk: 'high',
      approval: 'required', verify: 'product.tags.read', inverse: 'tag.save', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-CAT-DELETE-ZERO', 'G-CAT-EMPTY-OPERATIONAL', 'G-WRITE-TEST-STORE'],
    },
    {
      id: 'tag.sort', name: '分类排序', kind: 'write', targetType: 'tag', risk: 'medium',
      approval: 'required', verify: 'product.tags.read', inverse: 'tag.sort', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-WRITE-TEST-STORE'],
    },
    {
      id: 'discount.edit', name: '修改活动折扣', kind: 'write', targetType: 'activity', risk: 'high',
      approval: 'required', verify: 'discount.list', inverse: 'discount.edit', reversibleClass: 'baseline',
      implementation: 'contract-only', gateIds: ['G-WRITE-TEST-STORE'],
    },
    {
      id: 'discount.create', name: '创建折扣活动', kind: 'write', targetType: 'activity', risk: 'high',
      approval: 'required', verify: 'discount.list', irreversible: true,
      implementation: 'contract-only', gateIds: ['G-WRITE-TEST-STORE'],
    },
    {
      id: 'discount.offline', name: '活动下线', kind: 'write', targetType: 'activity', risk: 'high',
      approval: 'required', verify: 'discount.status.read', irreversible: true,
    },
  ],
}
