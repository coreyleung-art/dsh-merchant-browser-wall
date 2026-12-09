# Feishu Base 逐表索引

## MCP 动作原语库
- table_id: tblavylPPLnrTrQv
- rows: 83
- fields: 风险级(select:高|低|只读)、参数(text)、关联问题(link)、名称(text)、关联SOP(link)、创建时间(text)、文本(text)、点价(number)、平台(select:通用|跨平台|美团|京东|抖音)
- firstRow: {"record_id":"reczz28PUXyTaFOc","关联SOP":[],"关联问题":[],"创建时间":"2026-09-01 00:26:00","参数":"port、inviteId","名称":"报名状态权威核查（enterTime判定）","平台":["跨平台"],"文本":"apply_status_check","点价":1,"风险级":["只读"]}

## 能力清单
- table_id: tblpVLOwjC7LLS79
- rows: 49
- fields: 对应工具(text)、状态(select:已落地|文档中|待工具化)、能力名(text)、层级(select:策略|观察|操作|判断|评估)、类型(select:框架|模型|数据源|动作|铁律|规则)、内容(text)
- firstRow: {"record_id":"reczz28PVoC5I5Bu","内容":"①qty=朵数②销量列=朵数③价格=朵单价④reply_status≠评价未回复⑤delivery_duration去分秒字⑥实收率≠到手率⑦近30天有单≠历史有单⑧conversion_rate口径不明⑨字段空≠无数据⑩IS NOT NULL≠有内容(空字符串陷阱)","对应工具":"score-diagnose.js dataTraps","层级":["策略"],"状态":["已落地"],"类型":["框架"],"能力名":"数据口径陷阱10条"}

## 店铺管理
- table_id: tblYuurfRI24PGGn
- rows: 10
- fields: 体验分(number)、顾客端评分(number)、关联结论(link)、增长状态(select:下滑|持平|增长)、店名(text)、关联策略(link)、营业状态(select:营业中|停业|关店)、动销状态(select:不动销|低动销|正常动销|高动销)、备注(text)、平台(select:美团|京东|抖音)、店铺ID(number)、关联决策(link)、采集状态(select:采集中|停采)、品牌(select:守白|初蘅|江南西|客村·越秀|佛山禅城|体育东|觅趣)
- firstRow: {"record_id":"reczz28PVucnNPYF","体验分":null,"关联决策":[],"关联策略":[{"id":"reczz28PVx47UQNg"}],"关联结论":[],"动销状态":[],"品牌":[],"增长状态":[],"备注":null,"平台":["美团"],"店名":"天河3号店-初蘅天河","店铺ID":2,"营业状态":[],"采集状态":["采集中"],"顾客端评分":null}

## 问题分类
- table_id: tblh8uYL5RI8MHqQ
- rows: 10
- fields: 关联巡检任务(link)、关联处理原语(link)、问题名称(text)、大类(select:违规|售后|商品|流量|经营|系统)、严重程度(select:高|中|低)、判定标准(text)
- firstRow: {"record_id":"reczz28PVwtbzK3s","严重程度":["高"],"关联处理原语":[],"关联巡检任务":[],"判定标准":"平台处罚：引导线下退货/售后虚假/花图不符/大促管控","大类":["违规"],"问题名称":"违规"}

## 经营策略
- table_id: tbl414cqZN3IKefw
- rows: 17
- fields: 适用平台(text)、状态(select:生效|待验证|已废弃)、要点(text)、策略名称(text)、关联店铺(link)、类型(select:分店策略|通用原则|铁律|不可判)
- firstRow: {"record_id":"reczz28PVx47WqL2","关联店铺":[{"id":"reczz28PVucnQBtn"}],"状态":["待验证"],"策略名称":"不救","类型":["分店策略"],"要点":"不动销，补单每单净亏60-90元，救活经济性不可判（缺有分后自然单量）","适用平台":"美团"}

## 巡检任务
- table_id: tblQVV6qGLOgAEuO
- rows: 17
- fields: 触发方式(select:定时|手动|事件)、执行频率(select:每日|多时段|每周|每月|事件驱动)、优先级(select:A|B|C|D)、采集器(text)、项编号(text)、关联问题分类(link)、频次(text)、负责人(text)、巡检项(text)
- firstRow: {"record_id":"reczz28PVxDUuxs3","优先级":["A"],"关联问题分类":[],"巡检项":"汇报差评情况","执行频率":["每日"],"触发方式":["手动"],"负责人":null,"采集器":null,"项编号":"I01","频次":"①每日"}

## 巡检执行记录
- table_id: tblY0epnCbFM34bj
- rows: 17
- fields: 处理状态(select:待处理|处理中|已解决)、发现时间(datetime)、解决时间(datetime)、记录编号(text)、严重程度(select:高|中|低)
- firstRow: {"record_id":"reczz28PW5gx8lDn","严重程度":["中"],"发现时间":"2026-10-20T08:30:00.000+08:00","处理状态":["待处理"],"解决时间":null,"记录编号":"JX-20261020-001"}

## 决策待办
- table_id: tblK7QCRrloe7X98
- rows: 13
- fields: 建议依据(text)、建议动作(text)、MEL判定(select:NO-GO|GO带条件|GO带观察)、风险级(select:高|低|只读)、截止时间(datetime)、关联结论(link)、待办标题(text)、关联店铺(link)、状态(select:待拍板|已批准|已拒绝|已执行)
- firstRow: {"MEL判定":[],"record_id":"reczz28PW66DRBGL","关联店铺":[],"关联结论":[],"建议依据":"近30日取消率7.5%（>5%阈值），决策型占73.5%（买错买贵），与花图不符同源","建议动作":"补商品详情降取消率（花材规格/尺寸/价格明细）","待办标题":"江南西取消率偏高7.5%","截止时间":null,"状态":["待拍板"],"风险级":["低"]}

## 结论日志
- table_id: tblLN5SSaMevVLpR
- rows: 13
- fields: 日期(datetime)、有效期(text)、置信度(select:事实|不变量|上限|推断|不可判)、结论内容(text)、结论编号(text)、依赖口径(text)、关联店铺(link)、关联决策(link)、是否入策略(select:是|否)、验证结果(select:已验证|未验证|部分验证)
- firstRow: {"record_id":"reczz28PW6T5UEXy","依赖口径":"order_sales近30日取消订单/总单","关联决策":[],"关联店铺":[],"日期":"2026-10-20T00:00:00.000+08:00","是否入策略":["否"],"有效期":"30天","结论内容":"江南西取消率7.5%偏高，主因决策型（买错买贵23单），与花图不符同源","结论编号":"JL-20261020-001","置信度":["事实"],"验证结果":[]}

## 工作流SOP
- table_id: tblHpeAjykGQiZ2q
- rows: 17
- fields: 调用原语(text)、类型(select:巡检|策略)、工作流标识(text)、步骤分解(text)、正常流程(text)、关联原语(link)、异常流程(text)、任务名称(text)、关联处置(link)
- firstRow: {"record_id":"reczz28PWE62HucW","任务名称":"检查有无违规","关联原语":[],"关联处置":[{"id":"reczz28PWbEMROjc"},{"id":"reczz28PWddt0ifX"},{"id":"reczz28PWddt0k6b"},{"id":"reczz28PWddt0tt3"},{"id":"reczz28PX0Md5oz2"},{"id":"reczz28PX1EPydKO"}],"工作流标识":null,"异常流程":"红线违规(引导线下/售后虚假)→立即告警→写决策待办(建议动作=申诉,风险级=高,截止=48h)；无数据(平台异常/未登录)→标记「采集失败」→重试或人工介入；API超时→标记「超时」→降级为T+1日报","正常流程":"无新增违规→记录「正常」进巡检执行记录(处理状态=已解决)→结束；有新增非红线违规→记录「观察」→进巡检执行记录(待处理)","步骤分解":"①调violation_list查违规列表→②violation_diff对比基线出新增→③判断是否红线→④按结果分流","类型":["巡检"],"调用原语":"①violation_list(violation插件/read)→②violation_diff(待工具化,暂手动)→③判断框架(违规红线判定)"}

## 诊断节点
- table_id: tblYXtAC37f5urlv
- rows: 164
- fields: 调用原语(text)、节点ID(text)、交叉引用(link)、判断条件(text)、节点类型(select:检查|处置|验证|终结)、否分支去(text)、关联SOP(link)、内容(text)、症状(select:S1体验分低|S2不动销|S3取消率高|S4花图不符|S5增长下滑|S6停业|S7差评激增|S8配送超时|S9曝光低|S10到手率低|S11退款投诉激增|S12商品批量下架|S13账号异常登录失效|S14库存售罄|S15竞品异动|S16平台限流降权|S17IM客服超时|S18系统面板异常)、是分支去(text)
- firstRow: {"record_id":"reczz28PWbEMPZks","交叉引用":[],"关联SOP":[],"内容":"查花图不符违规","判断条件":"有花图不符违规?","否分支去":"S1-2","是分支去":"S1-1A","症状":["S1体验分低"],"节点ID":"S1-1","节点类型":["检查"],"调用原语":"violation_list"}

## 症状索引
- table_id: tblkLOz6bgRme5yn
- rows: 18
- fields: 症状码(text)、关联场景(link)、症状名(text)、定义阈值(text)、数据源(text)、经营域(select:商品域|履约域|流量域|服务域|经营域|售后域|供给域|竞争域|平台域|系统域)
- firstRow: {"record_id":"reczz28PWdBzqQgT","关联场景":[{"id":"reczz28PXGN6mmex"}],"定义阈值":"平台体验分<60或暂无","数据源":"体验分+经营诊断diagnose表(权威评分:综合分/服务履约/营销活动,综合分≠体验分)","症状名":"体验分低","症状码":"S1","经营域":["经营域"]}

## 放行判断
- table_id: tbl61KznGLFGdljS
- rows: 5
- fields: MEL判定(select:GO继续|GO带条件|NO-GO停业)、附加条件(text)、整改时限(text)、诊断结果(text)
- firstRow: {"MEL判定":["NO-GO停业"],"record_id":"reczz28PWdE54j4u","整改时限":"48h","诊断结果":"红线违规(引导线下/售后虚假)","附加条件":"申诉或下架违规品"}

## 经营场景
- table_id: tblZLf3lnT3No3oY
- rows: 8
- fields: 预防动作(text)、异常处置(text)、场景名(text)、场景类型(select:节日大促|平台大促|生命周期|天气|舆情)、时间窗口(text)、易发症状(link)
- firstRow: {"record_id":"reczz28PXGN6lg85","场景名":"节日大促","场景类型":["节日大促"],"异常处置":"售罄→补货/下架防超卖；配送超时→加运力；取消激增→补详情","时间窗口":"节前1周~节后1天","易发症状":[{"id":"reczz28PX1kvHGoi"},{"id":"reczz28PWdBzqrRS"},{"id":"reczz28PWdBzqWFS"}],"预防动作":"备货2.5-3倍平时(教师节实测309单vs平时100单)+节日提价+加运力+提前上架节日款"}

## 日常节奏
- table_id: tblOopg3W8VNwCcH
- rows: 11
- fields: 节奏节点(text)、周期(select:每日|每周|每月)、时段(text)、动作内容(text)、调用原语(text)、正常流程(text)、异常流程(text)
- firstRow: {"record_id":"reczz28PXPSXNLS0","动作内容":"触发巡检提醒","周期":["每日"],"异常流程":"workflow失效→手动触发","时段":"08:30","正常流程":"提醒到位→开始每日循环","节奏节点":"每日-定时巡检","调用原语":"TimerTrigger workflow"}

## 结构变更登记
- table_id: tbl76mZmbo3D1OYX
- rows: 361
- fields: 动作类型(select:add_node|change_threshold|fix_conflict|fix_bug|migrate|other)、变更单号(text)、状态(select:已登记|已执行|已验证)、爆炸半径(text)、证据(text)、变更内容(text)、回滚点(text)、变更原因(text)、通道(select:feishu-structure|manual-plugin|relearn-plugin|document|capability)
- firstRow: {"record_id":"reczz28Pangu4rMO","动作类型":["add_node"],"变更内容":"S13 加 token 失效判断标准(S13-5/5A/5B)","变更单号":"CHG-001","变更原因":"递归学习发现token失效无判断标准,补「先拉起Chrome验证登录态」","回滚点":"删除 S13-5/5A/5B 三节点","爆炸半径":"仅S13诊断树","状态":["已验证"],"证据":"第40轮:用户指出「猜登录态过期」无依据","通道":["feishu-structure"]}

## 漂移监控
- table_id: tblHc33haY58gcDk
- rows: 7
- fields: 处置(select:修正操作|修正手册|纳入递归循环)、实际操作(text)、类型(select:阈值偏离|流程偏离|数据源偏离|结论偏离|判断标准偏离)、状态(select:待验证|已验证|已修正)、描述(text)、漂移单号(text)、手册标准(text)、验证结论(text)
- firstRow: {"record_id":"reczz28PanyK7fPo","处置":["修正操作"],"实际操作":"4店全超5%→判定5%是常态→放宽到8%","手册标准":"取消率越少越好,5%即诊断优化","描述":"取消率阈值放宽到8%","漂移单号":"DRIFT-001","状态":["已修正"],"类型":["阈值偏离"],"验证结论":"操作错:把普遍偏高误读成可接受,违反「优化分界非达标线」"}

## 目录地图
- table_id: tblxWAe6dBSKWnsU
- rows: 105
- fields: 承载方式(select:内部|iframe|新窗|待验证)、父菜单(text)、URL(text)、菜单名(text)、dataKey(text)、跳转类型(select:跳转|展开|外部)、层级(select:一级|二级)、实测状态(select:已实测|待验证)
- firstRow: {"URL":null,"dataKey":null,"record_id":"reczz28PiGzQP5yw","实测状态":["已实测"],"层级":["一级"],"承载方式":["内部"],"父菜单":null,"菜单名":"商家首页","跳转类型":["跳转"]}

## 规则手册
- table_id: tblbLc86MzwwoOzw
- rows: 26
- fields: 内容(text)、关联工具(text)、状态(select:生效|待补)、规则编号(text)、层级(select:整改规则R|纪律D|门G)、名称(text)
- firstRow: {"record_id":"reczz28PjmjNjttc","关联工具":"manual_diagnose_tree","内容":"症状编码唯一/四要素齐全/判据可机器判定/处置挂原语带验证","名称":"症状树整改标准(18症状154节点)","层级":["整改规则R"],"状态":["生效"],"规则编号":"R1"}

## 错题本
- table_id: tblKs6Ahyj5juVjf
- rows: 58
- fields: 错误机制(select:观测≠结论|推测当完结|检索面不足|能算出≠被验证|普遍当常态|张冠李戴|口径混淆|参数≠落点|环境坑)、错题描述(text)、错题类型(select:猜结论|口径陷阱|映射错|技术踩坑|其他)、正确做法(text)、错题编号(text)、是否已沉淀(select:已沉淀|未沉淀|部分沉淀)、触发场景(text)、来源轮次(text)
- firstRow: {"record_id":"reczz28Pjnw7qhQD","是否已沉淀":["未沉淀"],"来源轮次":"结论审查G1·第12轮","正确做法":"curl端口→拉起Chrome→看能否进后台","触发场景":"遇到Chrome掉线时","错误机制":["观测≠结论"],"错题描述":"G1 Chrome掉线→账号异常/登录失效(端口不通≠登录态失效)","错题类型":["猜结论"],"错题编号":"WB-001"}

## 盲区登记
- table_id: tblDJZ4U4koBhSbU
- rows: 15
- fields: 盲区描述(text)、缺口(text)、建议补法(text)、状态(select:待补|已补|已验)、来源(text)、盲区编号(text)、盲区类型(select:判断标准缺口|症状缺口|场景缺口|数据源缺口)
- firstRow: {"record_id":"reczz28PjoSm0DhI","建议补法":"写 scrape-product-list 采集在售清单","来源":"症状树S14","状态":["待补"],"盲区描述":"S14在售清单无采集脚本","盲区类型":["数据源缺口"],"盲区编号":"AR-001","缺口":"改价/库存/下架报错需在售清单,无自动化采集"}

## 巡检结果
- table_id: tbltyCfdmBqXYVNm
- rows: 90
- fields: 日期(datetime)、采集时点(datetime)、结果值(number)、异常标记(checkbox)、时效起点(datetime)、覆盖率(number)、数据源(text)、结果摘要(text)、版本(text)、批次号(text)、单位(select:条|元|分钟|个|行|单|%|—)、关联待办(text)、严重程度(select:P0|P1|P2|—)、唯一键(text)、明细(text)、判断依据(text)、采集器ID(text)、项编号(text)、关联巡检任务(text)、比较方向(select:越少越好|越多越好|区间内为好|仅记录)、结果编号(text)、关联店铺(text)、四态(select:正常|超阈值|采集失败|不可判|人工)、动作时效(text)、剩余小时(number)、建议动作(text)、保鲜判定(select:新鲜|临期|过期|无数据)、指标名(text)
- firstRow: {"record_id":"reczz28PsiCnguuK","严重程度":["—"],"保鲜判定":["新鲜"],"关联巡检任务":"I01","关联店铺":"初蘅天河","关联待办":null,"判断依据":"reviews.stars<=3 count=2 阈值3","剩余小时":null,"动作时效":null,"单位":["条"],"唯一键":"20261021_2_I01","四态":["正常"],"建议动作":"非超阈值，无需归因","异常标记":false,"批次号":"BATCH-20261021-0915","指标名":"差评数","数据源":"巡检采集","日期":"2026-10-21T00:00:00.000+08:00","时效起点":null,"明细":"{\"分类\":\"舆情\",\"症状\":[],\"说明\":\"差评数超阈值 → 走 S7 差评激增诊断树\"}","比较方向":["越少越好"],"版本":null,"结果值":2,"结果摘要":"差评2条","结果编号":"R-20261021-2-I01","覆盖率":null,"采集器ID":null,"采集时点":null,"项编号":"I01"}

## 每日经营结论
- table_id: tblcgHradT6jS0rb
- rows: 24
- fields: 异常项数(number)、日期(datetime)、写入时间(datetime)、置信度(select:事实|推断|不可判)、保鲜状态(text)、结论编号(text)、一句话结论(text)、超时动作数(number)、关联店铺(text)、时效状态(text)
- firstRow: {"record_id":"reczz28Psju9dlur","一句话结论":"初蘅天河今日体检正常，14 项无异常","保鲜状态":null,"关联店铺":"初蘅天河","写入时间":null,"异常项数":0,"日期":"2026-10-21T00:00:00.000+08:00","时效状态":null,"结论编号":"JY-20261021-初蘅天河","置信度":["不可判"],"超时动作数":0}

## 门店id链路
- table_id: tbldtOJVRn9oDr0A
- rows: 10
- fields: 状态(select:生效|待核|失效)、渠道(select:meituan|jd|douyin)、数据源(text)、storeId(text)、线上账号(text)、wmPoiId(text)、物理门店(text)、端口(text)、shippingId(text)
- firstRow: {"record_id":"reczz28PxVOF0uyg","shippingId":"1","storeId":"2","wmPoiId":"32768686","数据源":"目录地图实测","渠道":["meituan"],"物理门店":"天河店","状态":["生效"],"端口":"9201","线上账号":"初蘅天河"}

## 10月新品商品
- table_id: tblDtkwlfzFXosSS
- rows: 9
- fields: 原价(formula)、预估低位成本（花材资产+配送）(number)、低位毛利(formula)、店铺(text)、预估到手(number)、低位毛利率(formula)、所属分类(text)、商品图片(attachment)、店内码(text)、可上架日期(datetime)、出品尺寸要求(select:XS|S|M|L)、状态(select:已下架|售卖中|已售罄)、高位毛利率(formula)、高位毛利(formula)、预估高位成本（花材资材+配送）(number)、商品名称(text)
- firstRow: {"record_id":"reczz28Pz3ouzdz7","低位毛利":"65.84","低位毛利率":"0.557966102","出品尺寸要求":["M"],"原价":"472","可上架日期":"2026-10-22T00:00:00.000+08:00","商品名称":"【紫黛】紫玫瑰蝴蝶兰混搭花束送女友送闺蜜生日惊喜鲜花速递同城配送花店送花上门","商品图片":[{"file_token":"HUxZbwt38ouUVCxMkGicoPZKnuf","name":"product_1.png","size":562988},{"file_token":"Fh4lbpwGkonZnrxufEncj8dZnff","name":"product_hd_1.jpg","size":160824}],"店内码":"a2026101217008","店铺":"越秀账号(客村店/越秀店)","所属分类":"10月新品","状态":["已下架"],"预估低位成本（花材资产+配送）":38,"预估到手":118,"预估高位成本（花材资材+配送）":50,"高位毛利":"53.84","高位毛利率":"0.456271186"}

## 门店档案
- table_id: tbliZmXf5b8NhLt5
- rows: 10
- fields: 状态(select:营业中|停业|断更|已停用)、品类(text)、登录态(select:已登录|未登录|未运行|未核验)、渠道(select:美团|京东|抖音|淘宝|快手)、备注(text)、地址(text)、发货门店(select:天河店|客村店|佛山禅城店|越秀店|江南西店)、store_id(number)、端口(number)、门店名(text)、线上店铺名(text)、wmPoiId(number)、acctId(number)、最后摸查时间(datetime)、数据最后日期(text)
- firstRow: {"acctId":280637477,"record_id":"reczz28QIbNSIfss","store_id":2,"wmPoiId":32768686,"发货门店":["天河店"],"品类":"鲜花蛋糕（xianhuadangao）","地址":"广州市天河区六运五街27号102室","备注":"账号 mt979453b；2026-10-22 实测：首页显示营业中、IM 在线；订单数据截至 20261021","数据最后日期":"2026-10-21","最后摸查时间":"2026-10-22T11:00:00.000+08:00","渠道":["美团"],"状态":["营业中"],"登录态":["已登录"],"端口":9201,"线上店铺名":"初蘅（天河店）","门店名":"天河3号店-初蘅天河"}

## 工程门
- table_id: tblpoObs2h1Rm1MT
- rows: 7
- fields: 事故背景(text)、文档(text)、状态(select:已建立|待接入)、门名(text)、插件(text)、约束(text)
- firstRow: {"record_id":"reczz28QMgxKE5z6","事故背景":"残留脚本占store2 CDP导致天河初蘅被控固定页面","插件":"dsh-plugin-cleanup-gate","文档":"MTM-工作收尾结构门","状态":["已建立"],"约束":"收尾必杀残留+释放CDP+恢复页面，漏收尾→GATE_CLEANUP_INCOMPLETE","门名":"工作收尾门"}

## 商品编辑字段登记
- table_id: tblzo1UvfK8UDpsg
- rows: 64
- fields: DOM 选择器(text)、备注(text)、走查状态(select:已实测|不可判|未走查)、字段名(text)、模块(text)、读取方式(text)、API 字段名(text)、Tab(select:基础详情|售卖信息|售卖规则|售后保障)、输入方式(select:input|select|radio|checkbox|switch|upload|textarea|table|readonly|group)、登记键(text)、validatorKey(text)、当前值示例(text)、字段类型(select:文本|数字|多行文本|单选|多选|开关|图片|视频|表格|只读|分组)、是否必填(select:是|否)
- firstRow: {"API 字段名":"name","DOM 选择器":"#name input.roo-input","Tab":["基础详情"],"record_id":"reczz28QRjDYmLHr","validatorKey":null,"备注":"上限 45 字，建议 8–45 汉字，禁特殊字符与表情","字段名":"商品名称","字段类型":["文本"],"当前值示例":"38/45","是否必填":["是"],"模块":"基础详情","登记键":"基础详情/基础详情/商品名称","读取方式":"input.value","走查状态":["已实测"],"输入方式":["input"]}

## 商品编辑页视觉档案
- table_id: tblEXBt2BQPxTyCP
- rows: 31
- fields: 视觉特征(text)、截图文件(text)、编号(text)、选择器(text)、名称(text)、控件形态(select:输入框|单选组|开关|表格|上传区|按钮|下拉|多行文本|只读文本)、层级(select:页面|模块|字段|开关|按钮)、Tab(select:基础详情|售卖信息|售卖规则|售后保障|页面级)、当前状态(text)、截图(attachment)、备注(text)
- firstRow: {"Tab":["页面级"],"record_id":"reczz28QSHC6ja4a","名称":"顶部 Tab 锚点栏","备注":"点击=页内锚点滚动，非面板切换；hash: #basicDetail/#sellInfo/#sellRule/#afterSale","层级":["页面"],"当前状态":"基础详情 选中","截图":[{"file_token":"OfKvb1fknoGxC1xXzVJcQY8znqe","name":"T-顶部Tab栏.png","size":8495},{"file_token":"YeChb5mk3oxsyIxd6doc3UOcnhn","name":"T-顶部Tab栏.png","size":8495}],"截图文件":"T-顶部Tab栏.png","控件形态":["按钮"],"编号":"P-01","视觉特征":"横向 4 项，选中项下方黄色下划线；滚动时吸顶","选择器":"[class*=tab-text]（4 个，文字匹配）"}

## 商品编辑页操作流程
- table_id: tblUJCkmbMnP1LcV
- rows: 22
- fields: 截图文件(text)、定位方式(text)、动作(text)、风险提示(text)、步骤号(number)、预期结果(text)、流程_步骤(text)、流程(select:改价|改开关|上架下架|保存取消|Tab跳转)、目标对象(text)
- firstRow: {"record_id":"reczz28QSHN0he4P","动作":"打开商品编辑页","定位方式":"URL: /reuse/sc/product/page/detail-v2/editNew?spuId=&wmPoiId=&from=single&mode=edit","截图文件":"00-全页总览.png","步骤号":1,"流程":["改价"],"流程_步骤":"改价-01","目标对象":"editNew 页","预期结果":"页面加载，顶部 4 Tab 可见","风险提示":"确认 spuId 与 wmPoiId 属同一门店"}

## 采集器注册表
- table_id: tblykp2gQPaQsG0E
- rows: 13
- fields: sha16(text)、翻页等级(select:T1|T2|T3|T4|—)、目标页(text)、版本(text)、采集器(text)、参数(text)、校验(text)、工作流名称(text)、备注(text)、工作流标识(text)、状态(select:达标|待改|退役候选|待建|非采集器)
- firstRow: {"record_id":"reczz28QdSEiOzL6","sha16":null,"参数":"{}","备注":null,"工作流名称":"t","工作流标识":"test","校验":"{}","版本":"COLLECTOR-SPEC-v1","状态":["达标"],"目标页":"p","翻页等级":["T1"],"采集器":"x"}

## 采集策略表
- table_id: tblDjnNrBmEe6PHm
- rows: 3
- fields: 阈值(text)、备注(text)、校验式(text)、生效状态(select:生效|待验证|停用)、工作流(text)、口径(text)、版本(text)、策略标识(text)
- firstRow: {"record_id":"reczz28QdmHk9GBE","口径":"商品级点击率=点击人数÷曝光人数（商品级无进店率列）","备注":"严格口径，仅1个","工作流":"product-funnel","校验式":"count=total_reported 且 销量合计对齐","版本":"COLLECTOR-SPEC-v1","生效状态":["生效"],"策略标识":"INEFF-EXPO-STRICT","阈值":"曝光>100 且 月售>0 且 点击率<1%"}

## 采集执行记录
- table_id: tblTtvE4KXepfKy2
- rows: 1
- fields: 备注(text)、条数(number)、runId(text)、退出码(number)、工作流(text)、开始时间(text)、结束时间(text)、覆盖率(number)、校验结果(text)、门店(text)、采集器(text)
- firstRow: {"record_id":"reczz28QddNyPGAD","runId":"RUN-20261022T233046Z","备注":"T2全量486/486（近30日 2026-09-23~10-22）","工作流":"product-funnel","开始时间":"2026-10-22T23:27:00Z","条数":486,"校验结果":"①条数486=total_reported486 ✅ ②销量合计9206 ✅ ③缺页率0%≤2% ✅","结束时间":"2026-10-23T00:00:00Z","覆盖率":100,"退出码":0,"采集器":"product-funnel-collect.js","门店":"s2天河"}

## 工作流聚合
- table_id: tbl50phqwemRrAXd
- rows: 22
- fields: 备注(text)、工作流标识(text)、表id(text)、阈值(text)、数据源(select:page|order_sales)、动作(text)、采集器(text)、门(text)、窗口(text)、工作流名称(text)、状态(select:已落地|规划中)
- firstRow: {"record_id":"reczz28QflXTCWye","动作":"decline","备注":"A：全店商品，同周期环比（30日 vs 前30日）","工作流名称":"页面环比下滑","工作流标识":"page-ring-decline","数据源":["page"],"状态":["已落地"],"窗口":"7,15,30","表id":"tblVl4IEd6T0fjmG","采集器":"product-funnel-collect.js","门":"none","阈值":"{\"light\": 25, \"deep\": 50, \"crash\": 70}"}

## 取数锚点表
- table_id: tblcufTuMvSxkz5y
- rows: 7
- fields: 状态(select:已锚定|待锚定)、数值名(text)、来源原语/工作流(text)、飞书子页面链接(text)、数值口径(text)、来源页面(text)、来源按钮/操作(text)、验证方法(text)
- firstRow: {"record_id":"reczz28Qdyj0wNSe","数值口径":"商品级曝光次数（近N日累计）","数值名":"曝光人数","来源原语/工作流":"product-funnel-collect.js（T2 跳页+首行变化+三重校验）","来源按钮/操作":"右上「指标配置」→ 勾选「曝光人数」（默认列不含，必须勾）","来源页面":"商品分析 → 全部商品分析 → 商品明细","状态":["已锚定"],"飞书子页面链接":"https://my.feishu.cn/docx/I3eAdi1FJoxWNIxo6UKcpjwFnMb","验证方法":"采集器读表头断言「曝光人数」列索引≥0；条数=total_reported"}

## 低效曝光明细
- table_id: tblAcyUnsKSJGfOd
- rows: 101
- fields: 建议(text)、点击人数(number)、主表图片(lookup)、档位(select:严格低效(<1%)|低效有动销(<3%)|有曝光零成交)、主表价格(lookup)、门店ID(text)、runId(text)、pcode(text)、创建时间(created_at)、门店名(text)、最后更新时间(updated_at)、点击率(number)、销量(number)、日期(text)、主表件数(lookup)、曝光人数(number)、主表商品名(lookup)、商品名(text)、统计区间(text)、spuId(text)、唯一键(text)
- firstRow: {"pcode":"MH4Z708","record_id":"reczz28Qe5DFC0gG","runId":"RUN-20261023T072800Z","spuId":"26461334952","主表件数":"","主表价格":"195.00","主表商品名":"黄金万两-300支大麦花篮开业花篮开业大吉开业乔迁送礼祝贺朋友鲜花花篮同城送花篮送货上门","主表图片":"http://p1.meituan.net/sgopen/8736dcc0b4dcf7a4411b4cbd845024fa2057386.png@800h_800w_1e","创建时间":"2026-10-23T07:57:07.000+08:00","唯一键":"2026-10-23_s2_MH4Z708","商品名":"黄金万两-300支大麦花篮开业花篮开业大吉开业乔迁送礼祝贺朋友鲜花花篮同城送花篮送货上门","建议":"有曝光零成交→主图/标题/价格严重问题","日期":"2026-10-23","曝光人数":145,"最后更新时间":"2026-10-23T16:52:52.000+08:00","档位":["有曝光零成交"],"点击人数":0,"点击率":0,"统计区间":"近30日","销量":0,"门店ID":"32768686","门店名":"初蘅（天河店）"}

## 低效曝光汇总
- table_id: tblveQW9tr4sLKCJ
- rows: 1
- fields: 零成交数(number)、低效有动销数(number)、runId(text)、总低效数(number)、备注(text)、零成交变化(number)、告警等级(select:正常|关注|警告|严重)、日期(text)、昨日零成交数(number)、门店ID(text)、严格低效数(number)、采集覆盖率(number)、门店名(text)
- firstRow: {"record_id":"reczz28QdzkNUIYx","runId":"RUN-20261023T072800Z","严格低效数":1,"低效有动销数":17,"告警等级":["警告"],"备注":"排除6个单拍不送/贺卡/赠品/配花配叶配件后：零成交5+低效有动销17=22个唯一商品","总低效数":22,"日期":"2026-10-23","昨日零成交数":0,"采集覆盖率":100,"门店ID":"32768686","门店名":"初蘅（天河店）","零成交变化":5,"零成交数":5}

## 成交下滑明细
- table_id: tblVl4IEd6T0fjmG
- rows: 129
- fields: 档位(select:崩降≥70%|深降≥50%|轻降≥25%|无下滑|上涨|不可判)、门店名(text)、主表商品名(lookup)、日期(text)、唯一键(text)、对比销量(number)、主表图片(lookup)、点击率(number)、备注(text)、runId(text)、主表价格(lookup)、曝光人数(number)、商品名(text)、对比点击(number)、门店ID(text)、下滑率(number)、主表件数(lookup)、对比曝光(number)、周期天数(number)、当前销量(number)、pcode(text)、ring原文(text)、点击人数(number)、ring语义(text)、spuId(text)
- firstRow: {"pcode":"MH4SDJ04","record_id":"reczz28QfOuon9qz","ring原文":"7,341 较前30日22.04% 商圈同行-","ring语义":"相对百分比","runId":"RUN-20261023T082000Z","spuId":"26460387804","下滑率":null,"主表件数":"125.64","主表价格":"8.00","主表商品名":"天生靓丽-粉玫瑰白玫瑰花混搭玩偶KT猫花束生日礼物鲜花送女友闺蜜花店送花上门","主表图片":"http://p0.meituan.net/sgopen/2f9576d2e30ad703928cd1d408cce2e1868230.png@800h_800w_1e","周期天数":30,"唯一键":"20261023_32768686_MH4SDJ04_30","商品名":"天生靓丽-33朵粉玫瑰白玫瑰花混搭玩偶kt猫花束生日鲜花礼物送女友花店送花上门","备注":"剔除配件后干净清单","对比曝光":null,"对比点击":null,"对比销量":null,"当前销量":7341,"日期":"2026-10-23","曝光人数":28696,"档位":["无下滑"],"点击人数":2920,"点击率":10.176,"门店ID":"32768686","门店名":"初蘅（天河店）"}

## 成交下滑汇总
- table_id: tbl0D5Shg4BcNRq3
- rows: 1
- fields: 下滑变化(number)、门店ID(text)、告警等级(select:正常|关注|警告|严重)、门店名(text)、runId(text)、崩降数(number)、深降数(number)、日期(text)、昨日总下滑数(number)、采集覆盖率(number)、轻降数(number)、备注(text)、总下滑数(number)、周期天数(number)
- firstRow: {"record_id":"reczz28Qf93n1f3Q","runId":"RUN-20261023T081000Z","下滑变化":20,"告警等级":["警告"],"周期天数":30,"备注":"486全量采集，sales ring 47条，下滑20个","崩降数":2,"总下滑数":20,"日期":"2026-10-23","昨日总下滑数":0,"深降数":12,"轻降数":6,"采集覆盖率":100,"门店ID":"32768686","门店名":"初蘅（天河店）"}

## 高曝光零成交
- table_id: tblTmmYLRcQwvpCF
- rows: 46
- fields: 主表件数(lookup)、点击人数(number)、门店ID(text)、商品名(text)、主表图片(lookup)、原因(text)、主表价格(lookup)、主表商品名(lookup)、数据依据(text)、曝光人数(number)、销量(number)、建议(text)、周期(text)、点击率(number)、spuId(text)、pcode(text)
- firstRow: {"pcode":"MH4Z708","record_id":"reczz28Qfpj0pm0I","spuId":"26461334952","主表件数":"","主表价格":"195.00","主表商品名":"黄金万两-300支大麦花篮开业花篮开业大吉开业乔迁送礼祝贺朋友鲜花花篮同城送花篮送货上门","主表图片":"http://p1.meituan.net/sgopen/8736dcc0b4dcf7a4411b4cbd845024fa2057386.png@800h_800w_1e","原因":"30天曝光>100但0点击，差「成交」一环","周期":"30天","商品名":"黄金万两-300支大麦花篮开业花篮开业大吉开业乔迁送礼祝贺朋友鲜花花篮同城送花篮送货上门","建议":"补单","数据依据":"30天曝光151/点击0/销量0，点击率0%","曝光人数":151,"点击人数":0,"点击率":0,"销量":0,"门店ID":"32768686"}

## 补单建议
- table_id: tbl4BBTmft6czkgy
- rows: 49
- fields: 建议(select:补单|观察|不补)、spuId(text)、主表商品名(lookup)、主表图片(lookup)、优先级(select:🥇高|🥈中|🥉低)、pcode(text)、原因(text)、销量(number)、数据依据(text)、分析逻辑(text)、曝光人数(number)、主表件数(lookup)、点击率(number)、门店ID(text)、商品名(text)、点击人数(number)、周期(text)、主表价格(lookup)
- firstRow: {"pcode":"MH4Z708","record_id":"reczz28QfplDev0F","spuId":"26461334952","主表件数":"","主表价格":"195.00","主表商品名":"黄金万两-300支大麦花篮开业花篮开业大吉开业乔迁送礼祝贺朋友鲜花花篮同城送花篮送货上门","主表图片":"http://p1.meituan.net/sgopen/8736dcc0b4dcf7a4411b4cbd845024fa2057386.png@800h_800w_1e","优先级":["🥇高"],"分析逻辑":"曝光>100（流量够）+ 点击=0（转化断）→ 补单带动「点→销→权重」","原因":"30天曝光>100但0点击，差「成交」一环","周期":"30天","商品名":"黄金万两-300支大麦花篮开业花篮开业大吉开业乔迁送礼祝贺朋友鲜花花篮同城送花篮送货上门","建议":["补单"],"数据依据":"30天曝光151/点击0/销量0，点击率0%","曝光人数":151,"点击人数":0,"点击率":0,"销量":0,"门店ID":"32768686"}

## 两级维度下滑
- table_id: tblvKu3WM8PUyK0r
- rows: 104
- fields: 主表图片(lookup)、二级单量7(number)、数据依据(text)、二级单量30(number)、主表价格(lookup)、日均7(number)、门店ID(text)、主表件数(lookup)、一级单量30(number)、pcode(text)、日均30(number)、降幅(number)、档位(select:崩降≥70%|深降≥50%|轻降≥25%)、spuId(text)、主表商品名(lookup)、商品名(text)
- firstRow: {"pcode":"MH4Z1012","record_id":"reczz28QkHFYT9a0","spuId":"26461334942","一级单量30":6,"主表件数":"1.00","主表价格":"8.00","主表商品名":"甜心kitty-33朵曼塔玫瑰心形kt猫花束生日礼物送女友送闺蜜送朋友生日花束鲜花配送上门","主表图片":"http://p0.meituan.net/sgopen/203d0d694f6f8e48d879d1cf93e043a2803034.jpg@800h_800w_1e","二级单量30":6,"二级单量7":0,"商品名":"甜心kitty-33朵曼塔玫瑰心形kt猫礼物送女友闺蜜生日鲜花配送上门","数据依据":"30天单量6(日均0.2) vs 7天单量0(日均0) 降幅100%（单量=下单人数，非qty）","日均30":0.2,"日均7":0,"档位":["崩降≥70%"],"门店ID":"32768686","降幅":100}

## 全量商品主表
- table_id: tbl8OFpH1oINjG8z
- rows: 3105
- fields: 活动价(number)、月售(number)、售卖状态(number)、朵数(text)、门店ID(text)、单位类型(text)、色系(text)、主分类(text)、端口(text)、库存(number)、支数(number)、全部场景分类(text)、标签(text)、花材(text)、价格(number)、件数(number)、商品名(text)、销量状态(select:有销量|零销量)、图片(text)、spuId(text)
- firstRow: {"record_id":"reczz28Qn8eJBmTm","spuId":"28237430120","主分类":"送爱人【心动】","件数":null,"价格":472,"全部场景分类":"送爱人【心动】 / 送闺蜜【相伴】","单位类型":"普通","售卖状态":0,"商品名":"【紫黛】紫玫瑰蝴蝶兰混搭花束送女友送闺蜜生日惊喜鲜花速递同城配送花店送花上门","图片":"http://p0.meituan.net/shangouproductapi/ec119dfe9eaec42e912919168ba9f795254739.jpg@800h_800w_1e","库存":100,"支数":null,"月售":0,"朵数":null,"标签":"10月新品","活动价":null,"端口":"9201","色系":"粉色系【柔情】","花材":"蝴蝶兰【高雅】","销量状态":["零销量"],"门店ID":"32768686"}

## 订单日汇总
- table_id: tbl5zCCtZu2zHGsX
- rows: 809
- fields: 净销售额(number)、日期(text)、门店ID(text)、订单数(number)、件数(number)、毛销售额(number)
- firstRow: {"record_id":"reczz28QuFer2WjL","件数":115,"净销售额":1427.61,"日期":"20261021","毛销售额":4892,"订单数":18,"门店ID":"2"}

## 商品日销汇总
- table_id: tblI9Ro4yefcam8G
- rows: 16803
- fields: 商品名(text)、件数(number)、毛销售额(number)、日期(text)、门店ID(text)
- firstRow: {"record_id":"reczz28QuFwZNszK","件数":3,"商品名":"【Fairy仙女的花】粉玫瑰蝴蝶兰抱抱桶鲜花送女友朋友长辈生日鲜花店配送上门","日期":"20261021","毛销售额":644,"门店ID":"2"}

## 商品大类
- table_id: tbl7V4RGcVYrMoty
- rows: 198
- fields: 商品数(number)、采集时间(text)、分类名(text)、排序(number)、分类ID(number)、父分类(text)、门店ID(text)、层级(number)、门店名(text)
- firstRow: {"record_id":"reczz28QuHxM4yXf","分类ID":1513092585,"分类名":"未分类","商品数":39,"层级":1,"排序":1,"父分类":null,"采集时间":null,"门店ID":"32768686","门店名":"天河"}

## 商品大类清单
- table_id: tbldIVx1MXWgpzXb
- rows: 198
- fields: 采集时间(text)、分类名(text)、门店名(text)、层级(number)、父分类(text)、商品数(number)、门店ID(text)、分类ID(number)、排序(number)
- firstRow: {"record_id":"reczz28QtMDiJ7kg","分类ID":1513092585,"分类名":"未分类","商品数":39,"层级":1,"排序":1,"父分类":null,"采集时间":"2026-10-23 14:51:36","门店ID":"32768686","门店名":"天河"}

## 订单明细-2026Q4
- table_id: tblYtKqFNnM3kIMQ
- rows: 2501
- fields: 毛销售额(number)、净销售额(number)、数量(number)、门店ID(text)、商品名(text)、sku(text)、日期(text)、订单号(text)
- firstRow: {"record_id":"reczz28QuIzhcF9Q","sku":"MH4Z205","净销售额":60,"商品名":"无畏山海-19朵碎冰蓝抱抱桶小熊抱抱桶花束送男友女友闺蜜花店送花上门","数量":1,"日期":"20261021","毛销售额":320,"订单号":"2902354180385892473","门店ID":"2"}

## 未分类建议
- table_id: tblccSXx7ZtovBXW
- rows: 379
- fields: 依据(text)、商品名(text)、门店(text)、spuId(text)、建议分类(text)
- firstRow: {"record_id":"reczz28QuRn1YPiG","spuId":"24479759615","依据":"名字关键词匹配","商品名":"【生意兴隆】（单个）向日葵玫瑰混搭花篮送朋友开业大吉乔迁之喜花店送花上门","建议分类":"向日葵花【阳光】","门店":"体育东"}

## 商品分类结构
- table_id: tbl6kB6qTfxAZCzR
- rows: 144
- fields: 顺序(number)、门店(text)、二级明细(text)、类型(select:运营位|结构轴|场景|人群|自用|空间|配件|低频|兜底|其他)、二级数(number)、分类名(text)、门店ID(text)、分类ID(text)、商品数(number)
- firstRow: {"record_id":"reczz28R6dvTkAae","二级数":0,"二级明细":null,"分类ID":"1775576632","分类名":"店长推荐【热卖】","商品数":5,"类型":["运营位"],"门店":"守白鲜花","门店ID":"28964828","顺序":1}

## 商品分类归属
- table_id: tbl5EMpLHB7sl47v
- rows: 0
- fields: 月售(number)、门店ID(text)、主分类(text)、色系(text)、朵数(text)、花材(text)、spuId(text)、价格(number)、门店(text)、全部场景分类(text)、商品名(text)
- firstRow: null

## 巡检结果-双兜底
- table_id: tblxXyUHv1yaHuWq
- rows: 814
- fields: 裁决(select:一致|不一致|仅DOM可信|仅视觉可信|两通道皆失败|无数据|无页面)、结果编号(text)、视觉耗时ms(number)、数据源(text)、采集时点(datetime)、批次号(text)、关联店铺(text)、明细(text)、分组(text)、共识值(text)、异常标记(checkbox)、截图路径(text)、DOM原值(text)、项名(text)、严重程度(select:P0|P1|P2|—)、项别名(text)、视觉原值(text)、唯一键(text)、日期(datetime)
- firstRow: {"DOM原值":"494","record_id":"reczz28RslsqJs41","严重程度":["—"],"共识值":"494","关联店铺":"体育东","分组":"供给","唯一键":"20261026_3_A01","异常标记":false,"截图路径":"/Users/coreyleung/dsh-collab/logs/dual-inspect/2026-10-26/体育东/shots/体育东-I10.png","批次号":"BATCH2-20261026-1058","数据源":"双兜底巡检","日期":"2026-10-26T00:00:00.000+08:00","明细":"{\"归一化\":\"count\",\"domError\":null,\"visionError\":null}","结果编号":"R2-20261026-3-A01","裁决":["一致"],"视觉原值":"全部494","视觉耗时ms":28196,"采集时点":"2026-10-26T10:26:00.000+08:00","项别名":"A01","项名":"商品总数"}
