/** 分类操作结构门，来源：飞书 Base「工程门」/「商品分类操作结构门」。 */
export const meituanGates = [
  {
    id: 'G-CAT-DELETE-ZERO',
    name: '删除分类前商品数必须为 0',
    rule: '删除任何分类前必须确认该分类商品数为 0；否则商品会掉入未分类且树里不可见。',
    severity: 'blocking',
    sourceTable: '工程门',
  },
  {
    id: 'G-CAT-REMOVE-KEEP-ONE',
    name: '移出分类必须保留至少一个分类',
    rule: 'opType=3 移出分类时，商品必须至少保留一个分类，否则整批失败。',
    severity: 'blocking',
    sourceTable: '工程门',
  },
  {
    id: 'G-CAT-SUBTAGS-APPEND',
    name: 'batchSaveTags 的 subTags 是追加不是替换',
    rule: '修改二级分类时不能把 subTags 当替换；必须先单独删除旧二级，再追加新二级。',
    severity: 'blocking',
    sourceTable: '工程门',
  },
  {
    id: 'G-CAT-ROOT-LIMIT',
    name: '一级分类上限 25（含未分类）',
    rule: '新增一级分类前先确认当前一级分类数小于 25，并优先合并/腾位。',
    severity: 'blocking',
    sourceTable: '工程门',
  },
  {
    id: 'G-CAT-EMPTY-OPERATIONAL',
    name: '0 商品分类可能仍是运营位',
    rule: '0 商品不等于无用；运营位、月度新品位即使为空也不能直接删除，必须人工确认。',
    severity: 'blocking',
    sourceTable: '工程门',
  },
  {
    id: 'G-WRITE-TEST-STORE',
    name: '真实写入门禁',
    rule: '平台真实写入只允许测试门店；预览不写平台。',
    severity: 'blocking',
    sourceTable: '规则手册',
  },
]
