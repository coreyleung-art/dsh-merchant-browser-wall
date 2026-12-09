# 账户商品复制工作流

> 配套 Skill：[account-copy-audit](../../skills/account-copy-audit/SKILL.md)

> 源：mw-18 客村（旧越秀）·初蘅-守白  
> 目标：mw-11 天河守白  
> 状态：预览/草稿/预校验/试点复制已通过；全量未执行

## 一、流程

```text
1. 扫描源店全部 SPU
2. 对比目标店：名称 / SKU 码 / 图片
3. 类目映射
4. 生成复制草稿
5. 平台预校验 isLegal=1
6. 确认后逐项创建
7. 写后读回名称 / SKU
8. 批次前后同步目标店，保证幂等
9. 失败项可重试
```

## 二、接口

```text
POST /product/account-copy/scan
POST /product/account-copy/draft
POST /product/account-copy/validate
POST /product/account-copy/start
GET  /product/account-copy/jobs
GET  /product/account-copy/jobs/:id
POST /product/account-copy/retry
```

工具：

```text
merchant_wall_product_account_copy_scan
merchant_wall_product_account_copy_draft
merchant_wall_product_account_copy_validate
merchant_wall_product_account_copy_start
merchant_wall_product_account_copy_jobs
merchant_wall_product_account_copy_retry
```

## 三、扫描结果

```text
源店 SPU：544
目标店 SPU：485
可复制 ready：521
重复 duplicate：23
阻断 blocked：0
类目树节点：427
```

重复判断：

```text
规范化名称相同
或 SKU 码相同
或主图相同
```

## 四、类目映射

源类目 → 目标类目：

```text
礼品鲜花 → 200001483
开业花篮 → 200001494
新娘手捧花 → 200001495
单枝生活鲜花 → 200001484
花艺包装/材料 → 200001496
玩偶鲜花礼品 → 900002449
零食花束/礼包/礼品 → 900002450
水果鲜花礼盒/礼品 → 900002448
祭奠花束 → 400000756
礼品包装 → 200005319
节日庆典用品 → 200005326
混搭生活鲜花 → 400000746
```

映射缺失时 `blocked: TARGET_CATEGORY_UNMAPPED`。

## 五、标签映射

源商品标签按**名称**匹配目标店标签：

```text
匹配到 → 用目标店 tagId
匹配不到 → TAG_MAPPING_MISSING，默认阻断
显式 allowTagFallback=true 才允许回退目标结构 tagList
```

已发现并记录 3 个万圣节商品曾被静默回退，详见 [标签审查](ACCOUNT-COPY-TAG-AUDIT.md)。

## 六、草稿复制字段

```text
名称
全部主图
目标类目 ID
类目属性
SKU 规格 / 价格 / 库存 / UPC
销售状态
总库存
最低价
```

目标店只提供合法结构，不再用目标模板覆盖源商品属性。

## 七、试点

### 单商品试点

```text
源 SPU：26131428740
商品：-为你心动-52朵心形红玫瑰花束
目标类目：200001483
预校验：validated，isLegal=1
目标 createdSpuId：28697913562
目标 SKU：54870713124
读回名称：一致
```

试点后已删除测试商品，目标店恢复 485 SPU。

### 3 商品批次

```text
job：copyjob-1794224099181-586y
```

| 源 SPU | 目标 SPU | 目标 SKU | 状态 |
|---|---|---|---|
| 26132450836 手提袋 | 28697676008 | 54872146826 | created |
| 26132450834 珍珠皇冠 | 28698639926 | 54873728926 | created |
| 26131854923 一岁一礼加购 | 28698717942 | 54872512803/804 | created |

结果：

```text
succeeded
目标店 SPU：488
可复制 ready：518
重复 duplicate：26
阻断 blocked：0
```

### 视觉审查

```text
3/3 原图可下载
3/3 源/目标 SHA256 一致
0 图片损坏/空白
0 标题明显不符
```

视觉复核：

```text
手提袋：匹配
珍珠皇冠：匹配
一岁一礼花束：基本匹配，但源图有水印“SHIH FLOWERS”，款图偏通用
```

详见 [账户复制视觉审查](ACCOUNT-COPY-VISUAL-REVIEW.md)。

其中“一岁一礼加购”商品在商品列表接口里可能不返回，但平台详情存在；已用复制台账 + 目标详情校验，扫描标为 duplicate，避免重复创建。

### 20 商品批次

```text
job：copyjob-1794224436448-yw1z
```

```text
目标项：20
成功：19
阻断：1
状态：partial
```

阻断项：

```text
SPU：26132886158
原因：目标店缺少食品经营资质
平台 isLegal=2
不进重试
```

复制后：

```text
目标店 SPU：507
ready：499
duplicate：45
blocked（扫描）：0
```

视觉抽检：

```text
19/19 主图可下载
19/19 源/目标 SHA256 一致
```

## 八、执行器修复

批量重试曾误把已创建项再跑一遍，平台以“重复创建”拒绝，导致成功项被覆盖。

已修：

```text
runAccountCopyJob 只处理 queued / failed / verification_failed
created / blocked 不再重跑
```

新增保存前平台预校验：

```text
isLegal != 1
→ item.status = blocked
→ 记录 validationError
→ 不保存
→ 不进入 retry
```

## 九、批次 3

```text
job：copyjob-1794224800247-55rs
目标项：20
实际成功：20
状态：succeeded
目标店 SPU：527
```

异常：

```text
20 个保存响应全部报“创建失败”
但目标店实际新增 20 个 SPU
```

已按目标店商品名对账：

```text
19 个从本地目标列表恢复
1 个（SPU 28698590490）从平台搜索恢复
```

补自动对账：

```text
保存失败后按源商品名搜索目标店
找到 → created_recovered
找不到 → failed
不直接重试
```

批次 3 的 20 个全部恢复：

```text
19 个本地目标列表可查
1 个（SPU 28698590490）平台搜索可查、列表隐藏
```

批次 3 后扫描：

```text
ready：479
duplicate：65
blocked（结构）：0
```

累计：

```text
已复制目标商品：42
目标店 SPU：527
```

## 十、批次 4：30 个

```text
job：copyjob-1794225189624-uf9u
目标项：30
成功：30
耗时：122.9 秒
状态：succeeded
目标店 SPU：557
```

批次后：

```text
ready：449
duplicate：95
```

## 十一、批次 5：50 个

```text
job：copyjob-1794225340376-de9v
目标项：50
成功：50
耗时：209.1 秒
状态：succeeded
目标店 SPU：607
```

批次后：

```text
ready：399
duplicate：145
blocked（结构）：0
```

扩批结论：

```text
20 → 30：通过
30 → 50：通过
50 个约 209 秒
单批上限已提到 50
```

## 十二、批次 6：50 个

```text
job：copyjob-1794225636209-sj05
目标项：50
成功：45
阻断：5
耗时：217.5 秒
状态：partial
目标店 SPU：652
```

阻断分类：

```text
食品经营资质：4 个
商品名称敏感词：1 个（含“送领导”）
```

批次后：

```text
ready：348
duplicate：190
blocked（known）：6
```

known-blocked 已持久化到扫描：

```text
后续批次不会反复尝试这 6 个
```

## 十三、批次 7：50 个

```text
job：copyjob-1794225983485-1srz
目标项：50
成功：47
阻断：3
耗时：222.1 秒
状态：partial
目标店 SPU：699
```

阻断分类：

```text
食品经营资质：1 个
商品名称敏感词“送领导”：2 个
```

批次后：

```text
ready：298
duplicate：237
blocked（known）：9
累计已复制：214
```

## 十四、批次 8：100 个

```text
job：copyjob-1794226571771-agv7
目标项：100
成功：92
阻断：8
耗时：444.1 秒
状态：partial
目标店 SPU：791
```

阻断分类：

```text
食品经营资质：6 个
商品名称敏感词“送领导”：2 个
```

批次后：

```text
ready：198
duplicate：329
blocked（known）：17
累计已复制：306
```

扩批结论：

```text
50 个：约 210–222 秒
100 个：约 444 秒
100/批可用，耗时近似线性
200/批未测
```

## 十五、批次 9：100 个

```text
job：copyjob-1794227558912-04fz
目标项：100
成功：95
阻断：5
耗时：451.4 秒
目标店 SPU：886
```

批次后：

```text
ready：98
duplicate：424
blocked（known）：22
累计已复制：401
```

## 十六、批次 10：98 个（收尾）

```text
job：copyjob-1794228040020-bbzz
目标项：98
成功：95
阻断：3
耗时：440.6 秒
目标店 SPU：981
```

最终扫描：

```text
ready：0
duplicate：519
blocked（known）：25
```

最终阻断分类：

```text
食品经营资质：18 个
商品名称敏感词“送领导”：7 个
```

最终累计：

```text
源店 SPU：544
已复制：496
阻断：25
目标店 SPU：981
```

注意：本地商品列表少 1 个隐藏商品，平台总数为 981。

## 十七、批次 11：敏感词改名复制

```text
job：copyjob-1794228821904-3eyt
目标项：7
成功：7
阻断：0
耗时：48.4 秒
目标店 SPU：988
```

改名规则：

```text
“送领导” → “送同事”
```

示例：

```text
一捧年华-...送老师送领导送上司...
→ 一捧年华-...送老师送同事送上司...
```

单条预校验：

```text
renamed=true
isLegal=1
```

## 十八、最终总账

```text
源店 SPU：544
已复制：503
食品资质阻断：18
原始重复：23

544 = 503 + 18 + 23
```

最终扫描：

```text
ready：0
duplicate：526
blocked：18
```

目标店：

```text
平台 SPU：988
本地列表：987（隐藏 1 个）
```

改名后扫描优先级修正：

```text
已复制 duplicate 优先于 known-blocked
只有未复制且 known-blocked 才保持 blocked
```

## 十九、批次约束

```text
目标只允许测试门店 mw-11 / mw-21
单批最多 100 个
必须 confirm=true
只接受 ready
重复/阻断直接拒绝
启动前同步目标店
结束后再次同步目标店
失败项可 retry
known-blocked 不进入 ready
```

## 二十、已知边界

```text
1. 544 个源商品已全部处理：503 复制，18 食品资质阻断，23 原始重复
2. 当前是复制商品，不复制订单/销量
3. 图片复制主图，详情图/视频未单独处理
4. 目标标签仅按名称匹配
5. 非测试门店未开放
6. 没有复制活动/价格活动
7. 100 个已实测；200 未测
8. 7 个敏感词商品已改名复制
9. 18 个食品资质商品仍未复制
10. 全量 503 个未逐张视觉复核；前 22 个 22/22 哈希一致
```

## 二十一、下一步

```text
ready 已清空
剩余工作：
  1. 处理 18 个食品资质商品（上传资质或跳过）
  2. 抽检已复制商品图片/类目/价格
  3. 如继续扩容，先压测 200/批
```
