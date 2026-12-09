# 平台字段写入配方

日期：2026-11-14  
适用：美团外卖商家版 / 闪购商家端商品编辑  
状态：只记录已在 `mw-11` 真实写入并读回的结构；未验证项明确标注

## 1. 总原则

```text
写前：读当前详情 + 每店保存模板
写中：只改目标字段，保留 tagList / category
写后：以 detail 读回为准，不认 save.message
失败：job 标记 failed，并暴露 save.message
```

不能把以下任一当成成功：

```text
save.message = 成功
接口 HTTP 200
job 执行完没有异常
```

只有读回等于目标值才算成功。

## 2. 保存载荷的两种来源

### 2.1 每店 SPU 保存模板

`getProductSavePayload(storeId, spuId)`。

适用：

```text
标题
主图
文字详情
图片详情
店内分类
SKU 字段
发货模式
售后保障
```

原因：

```text
模板里的 tagList 是平台能接受的精简结构
详情返回的 tagPath/tagSort 等展示字段会触发“传入的标签均不存在”
```

### 2.2 当前详情 fresh payload

`freshProductSavePayload(storeId, spuId)`。

适用：

```text
需要读取当前 productTpl.bindAttrTpl 的 valueList
需要读取当前 bindAttr 的实际值
```

注意：

```text
fresh payload 直接保存可能触发标签校验失败
需要先合入模板的 tagList，或只从 fresh 详情取缺失字段
```

## 3. 已验证字段

### 3.1 标题 `name`

```text
来源：保存模板
读回：detail.uniProductVo.name
```

要求：

```text
保留原 tagList
不把详情里的展示型标签字段原样回传
```

已验证：

```text
pcj-1794582198833-2pu7  写入
pcj-1794582224775-gouj  恢复
```

### 3.2 主图 `basePic`

```text
字段：basePic.picUrl
读回：detail.uniProductVo.basePic.picUrl
```

限制：

```text
必须使用无水印/无尺寸后缀的原始 URL
带 @88h_88w_1e 这类后缀会被平台拒绝
```

已验证：

```text
pcj-1794582982112-13e7  写入
pcj-1794583010188-utlo  恢复
```

### 3.3 文字详情 `productTextDesc`

```text
字段：uniProductVo.productTextDesc
读回：detail.uniProductVo.productTextDesc
```

需要保存模板，并保留 tagList。

已验证：

```text
pcj-1794583083498-240i  写入
pcj-1794583109035-985e  恢复
```

### 3.4 商品卖点 `sellingPoint`

```text
字段：uniProductVo.sellingPoint
读回：detail.uniProductVo.sellingPoint
```

已验证：

```text
pcj-1794584316564-tsc9  写入
pcj-1794584342062-24w5  恢复
```

### 3.5 图片详情 `detailImages`

```text
字段：uniProductVo.detailImages
读回：detail.uniProductVo.detailImages
```

要求：

```text
数组顺序必须保持
追加后读回数量应等于原数量 + 追加数量
```

已验证：

```text
pcj-1794584527320-rcsn  写入
pcj-1794584550899-7bi9  恢复
```

### 3.6 店内分类 `storeCategories`

```text
字段：uniProductVo.tagList
读回：detail.uniProductVo.tagList
```

要求：

```text
按标签树构造完整标签对象
不能只传标签名
add / remove 都要读回对比
```

已验证：

```text
pcj-1794584735831-ncon  新增
pcj-1794584762096-i11j  恢复
```

### 3.7 SKU 字段 `skuFields`

支持的 SKU 字段：

```text
barcode
grossWeight
minOrderCount
storeCode
```

读回：

```text
detail.uniProductVo.skus[].barcode / grossWeight / minOrderCount / storeCode
```

已验证：

```text
pcj-1794584917062-54p8  写入
pcj-1794584946022-qpvf  恢复
```

边界：

```text
全字段抽屉里的 SKU 控件尚未全部接
规格矩阵（规格类型 / 规格值）仍未覆盖
```

### 3.8 发货模式 `saleType`

```text
字段：uniProductVo.saleType
1 = 现货直发
2 = 预售（需要配送开始时间与可售时间，另行验证）
```

已验证：

```text
pcj-1794585656660-ref2
shippingMode: 1
fields.shippingMode: success
```

边界：

```text
只验证了 1
2 还需要 deliveryTime / deliveryEndTime 组合
```

预售 UI 结构（2026-11-14 实测）：

```text
发货模式 = 预售
必填：
  预售时间：开始时刻 - 结束时刻
  配送时间：开始时刻 - 结束时刻
可选：
  开售前预热
```

页面校验：

```text
预售时间不能为空
配送时间不能为空
```

当前未接入预售保存；不要只把 `saleType` 改成 2。

自动化尝试记录（2026-11-14）：

```text
连续 3 轮打开预售表单
点击日期面板后，日期未写入输入框
配送时间始终为空
每次均取消，未保存
最终商品保持 saleType=1 / deliveryTime=0 / deliveryEndTime=0
```

结论：预售写入标记 blocked，等待平台日期控件或真实请求结构。

只读预检 API：

```text
GET /product/presale/preflight?storeId=&spuId=
```

返回：

```json
{
  "saleType": 1,
  "mode": "in-stock",
  "shippingTimeX": "{\"code\":1,\"value\":\"-\"}",
  "presaleWindow": null,
  "deliveryTime": 0,
  "deliveryEndTime": 0,
  "blockers": [],
  "ready": true
}
```

预售商品会检查：

```text
presaleWindow.start / end 是否存在
deliveryTime / deliveryEndTime 是否非 0
```

缺项返回 blockers，不写平台。

### 3.9 售后保障 `returnPolicy`

真实位置不是顶层 `unconditionalReturnPrompt`，而是：

```text
uniProductVo.bindAttr[]
  找 code = 1200189689
  或 name = 无理由退货
  改 productPropValues
```

结构：

```json
{
  "code": "1200189689",
  "name": "无理由退货",
  "productPropValues": [
    {
      "id": 1300030895,
      "value": "不支持7天无理由退货",
      "picUrl": null,
      "sequence": 1,
      "isDefault": 0,
      "remark": null,
      "valueExtend": null,
      "description": null,
      "sell_status": 0
    }
  ]
}
```

valueId 来源：

```text
uniProductVo.productTpl.bindAttrTpl["1200189689"].valueList[]
  valueId
  value
```

不要改：

```text
productTpl.bindAttrTpl["1200189689"].valueList[].selected
```

这条路径保存返回成功，但读回不变，是假成功。

正确流程：

```text
读当前详情
→ 从 productTpl.valueList 找到目标 valueId
→ 替换 bindAttr.productPropValues
→ 用保存模板保存
→ 从 bindAttr 读回
```

已验证：

```text
pcj-1794586379573-ok6t  写入 7天无理由退货
pcj-1794586401096-o8ma  恢复 不支持7天无理由退货
```

### 3.10 可售时间 `shippingTimeX`

类型：

```text
必须是字符串
不能传对象
传对象报：
Cannot deserialize value of type java.lang.String from Object value
```

已读回的真实值：

营业全时段：

```json
{"code":1,"value":"-"}
```

指定时间点开售：

```json
{"code":2,"value":["2026-11-30 00:00:00","-"]}
```

字段含义：

```text
value[0] = 开始售卖时间
value[1] = 结束售卖时间；"-" 表示没有结束（点开售）
```

已验证的真实保存：

```text
商品：110测试
SPU：28700501931
门店：mw-11

操作：
  可售时间 → 指定时间可售
  可售方式 → 指定时间点开售
  日期 → 2026-11-30
  时间 → 00:00:00
  保存商品

读回：
  {"code":2,"value":["2026-11-30 00:00:00","-"]}
```

回滚：

```text
操作：可售时间 → 营业全时段可售 → 保存商品
读回：{"code":1,"value":"-"}
```

重要边界：

```text
只验证了“指定时间点开售”
“指定时间段售卖”的 value 结构未验证
自定义时间（非 00:00:00）未验证
```

插件接入状态：

```text
已接入字段 schema（saleTime）
已接入全字段抽屉（营业全时段 / 指定时间点开售）
已接入内容 job（shippingTimeX）

job 写入：pcj-1794641437276-czj0
job 恢复：pcj-1794641459202-rjiq
最终读回：{"code":1,"value":"-"}
```

仍未接入：

```text
指定时间段售卖
周期性可售
```

### 3.11 卖点展示期 `sellPointAvailableTimes`

类型：

```text
字符串
```

营业全时段展示：

```json
""
```

指定时间段展示：

```json
{"code":2,"value":["2026-11-30 00:00:00","2026-12-01 00:00:00"]}
```

字段探针结果：

```text
""                                                     isLegal=1
{"code":2,"value":[开始,结束]}                          isLegal=1
"全时段展示"                                            isLegal=2
{"code":1,"value":"-"}                                  isLegal=2
纯时间字符串 / 逗号拼接                                  isLegal=2
```

已验证：

```text
商品：110测试
SPU：28700501931

写入：pcj-1794641629585-827m
fields.sellingPointPeriod: success
读回：{"code":2,"value":["2026-11-30 00:00:00","2026-12-01 00:00:00"]}

恢复：pcj-1794641651584-lysm
fields.sellingPointPeriod: success
最终读回：""
```

插件已接入：

```text
schema: sellingPointPeriod editable
抽屉: 全时段展示 / 指定时间段展示 + 开始/结束时间
job: sellPointAvailableTimes
```

### 3.12 SKU 规格矩阵（只读）

规格定义：

```text
uniProductVo.saleAttr[]
  code: 规格维度 code
  name: 规格维度名，例如“更多规格”
  productPropValues[]: 该维度的可选值
```

每个 SKU 的规格值：

```text
uniProductVo.skus[].productSku.skuSpec.spec
```

或：

```text
productSku.skuSpec.saleAttrs[]
```

实测样本：

```text
SPU: 25027151490
saleAttr[0].name: 更多规格
可选值: 黄色 / 紫色 / 玫红色 / 各一束
skus.length: 4
skuSpec.spec: 黄色 / 紫色 / 玫红色 / 各一束
```

插件状态：

```text
SKU 明细表已增加“规格”列，只读展示 skuSpec.spec
未接规格新增 / 删除 / 改值
未接多规格组合矩阵的写入
```

规格写入尝试记录：

```text
试过单维度改名：黄色 → 黄色测试
平台实际改变了 saleAttr 和 skuSpec.spec
但 job 被 tagList 校验判失败：
“传入的标签均不存在” / “商品分类不能为空”
最终已恢复为 黄色

结论：规格写入不能按普通保存模板直接提交
必须先解决 tagList 与 category 的组合校验
当前已撤回 specRename 写入分支，只保留只读展示

因此 SKU 规格写入标记 blocked：

```text
试过保存模板 / fresh / 模板+类目 / fresh+模板 tagList
平台值会变，但校验始终判失败
已恢复测试商品并删除写入分支
```
```

### 3.13 可选服务 `customAttr`

真实位置：

```text
uniProductVo.customAttr[]
```

结构：

```json
[
  {
    "code": "0",
    "name": "测试服务",
    "productPropMeta": {
      "required": 0,
      "inputType": 0,
      "textMaxLength": 0,
      "sequence": 1,
      "optionMaxSize": 0,
      "characterType": null
    },
    "productPropValues": [
      {
        "id": 0,
        "value": "可选",
        "picUrl": "",
        "sequence": 1,
        "isDefault": 0,
        "remark": "",
        "valueExtend": "",
        "description": "",
        "sell_status": 0
      }
    ]
  }
]
```

注意：

```text
不是 merchantExtendInfo
不是 buyNotice
详情没有配置时 customAttr = []
```

插件接入：

```text
schema: optionalServices editable
全字段抽屉: 每行“服务名:选项1,选项2”
job: optionalServices 数组；空数组表示清空
```

真实验证：

```text
添加：pcj-1794643205038-sy8m
fields.optionalServices: success
读回 customAttr: 测试服务 / 可选

清空：pcj-1794643225233-cdcj
fields.optionalServices: success
最终读回 customAttr: []
```

## 4. 假成功案例

### 4.1 售后保障字符串

```text
写 unconditionalReturnPrompt = 无理由退货
save.message = 成功
readback = 空
```

结论：

```text
顶层字段不是真实落点
```

### 4.2 售后保障 productTpl

```text
改 productTpl.bindAttrTpl[1200189689].valueList[].selected
save.message = 成功
readback = 不支持7天无理由退货
```

结论：

```text
productTpl 是展示模板，不是写入通道
```

### 4.3 标签

```text
save 返回成功
/product/tags/associations 没变化
```

修复：

```text
写后读 associations
add / remove 对比
```

## 5. UI 时间选择器经验

平台“可售时间”不是普通输入框，是日期 + 时间选择器。

有效操作顺序：

```text
点击“可售时间”输入框
→ 日期面板打开
→ 点击目标日期
→ 点击空白处关闭面板
→ 点击“保存商品”
→ 等待“正在加载”结束
→ 读取 detail 的 shippingTimeX
```

无效做法：

```text
直接给 input.value 赋值
只调用 React onChange
只传 shippingTimeX 字符串
```

这些都不会进入平台表单状态。

## 6. 测试约束

```text
只允许测试门店：mw-11 / mw-21
生产门店只读
每次写入必须有 before 值
每次写入必须有读回
每次写入必须有恢复或明确不回滚的原因
```

## 7. 相关代码

```text
merchant-browser-wall/wall-core.js
merchant-browser-wall/product-field-schema.js
merchant-browser-wall/client.js
```

## 8. 排障顺序

遇到新字段时按这个顺序，不要先猜保存结构：

```text
1. 打开平台编辑页，确认控件类型
2. 读当前 detail，记录 before
3. 用字段探针确认顶层字段是否合法
4. 如果探针通过但读回不变，查是否有独立属性/模板结构
5. 用平台 UI 真实操作一次，读回真实值
6. 再把真实结构接进 job
```

反例：

```text
按商品详情全量扫描找样本
→ 慢且容易超时

直接给受控 input 赋值
→ 不进入 React 表单状态

只改 productTpl 展示结构
→ save 成功但读回不变
```

每次只验证一个字段、一个商品、一个门店；通过后再扩量。

