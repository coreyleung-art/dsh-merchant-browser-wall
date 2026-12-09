export const PRODUCT_FIELD_SCHEMA = {
  version: 1,
  platform: 'meituan',
  sections: [
    {
      id: 'basic',
      label: '基础详情',
      fields: [
        { id: 'name', label: '商品名称', level: 'spu', type: 'text', required: true, maxLength: 45, capability: 'editable', source: 'name' },
        { id: 'categoryId', label: '商品类目', level: 'spu', type: 'category', required: true, capability: 'editable', source: 'category' },
        { id: 'images', label: '商品图片', level: 'spu', type: 'imageList', required: true, maxItems: 10, capability: 'partial', source: 'basePic' },
        { id: 'attributes', label: '类目属性', level: 'spu', type: 'attributes', required: true, capability: 'editable', source: 'attributes' },
        { id: 'sellingPoint', label: '商品卖点', level: 'spu', type: 'text', maxLength: 15, capability: 'editable', source: 'sellingPoint' },
        { id: 'sellingPointPeriod', label: '卖点展示期', level: 'spu', type: 'sellingPointPeriod', options: ['全时段展示', '指定时间段展示'], capability: 'editable', source: 'sellPointAvailableTimes' },
        { id: 'detailImages', label: '图片详情', level: 'spu', type: 'imageList', maxItems: 40, capability: 'editable', source: 'productPicDesc' },
        { id: 'reviewVideo', label: '评测视频', level: 'spu', type: 'video', capability: 'unverified', source: 'videoVo' },
        { id: 'coverVideo', label: '封面视频', level: 'spu', type: 'video', capability: 'unverified', source: 'videoVo' },
        { id: 'detailText', label: '文字详情', level: 'spu', type: 'textarea', maxLength: 200, capability: 'editable', source: 'productTextDesc' },
        { id: 'storeCategories', label: '店内分类', level: 'spu', type: 'tagList', required: true, capability: 'editable', source: 'tagList' },
      ],
    },
    {
      id: 'sales',
      label: '售卖信息',
      fields: [
        { id: 'specs', label: '商品规格', level: 'spu', type: 'specMatrix', capability: 'readOnly', source: 'skus' },
        { id: 'barcode', label: '条形码', level: 'sku', type: 'text', capability: 'readOnly', source: 'skus' },
        { id: 'price', label: '价格', level: 'sku', type: 'number', required: true, capability: 'editable', source: 'skus' },
        { id: 'stock', label: '库存', level: 'sku', type: 'number', required: true, capability: 'editable', source: 'skus' },
        { id: 'grossWeight', label: '毛重', level: 'sku', type: 'number', capability: 'readOnly', source: 'skus' },
        { id: 'storeCode', label: '店内码/货号', level: 'sku', type: 'text', capability: 'readOnly', source: 'skus' },
        { id: 'minPurchase', label: '起购数', level: 'sku', type: 'number', required: true, capability: 'readOnly', source: 'skus' },
        { id: 'shelfCode', label: '货架码/位置', level: 'sku', type: 'text', capability: 'unverified', source: 'skus' },
        { id: 'optionalServices', label: '可选服务', level: 'spu', type: 'services', capability: 'editable', source: 'customAttr' },
        { id: 'shelf', label: '上/下架', level: 'spu', type: 'switch', capability: 'editable', source: 'sellStatus' },
        { id: 'shippingMode', label: '发货模式', level: 'spu', type: 'select', options: ['现货直发', '预售'], capability: 'editable' },
        { id: 'saleTime', label: '可售时间', level: 'spu', type: 'saleTime', options: ['营业全时段可售', '指定时间点开售'], capability: 'editable', source: 'shippingTimeX' },
        { id: 'singleOrderNoDelivery', label: '单点不送', level: 'spu', type: 'switch', capability: 'unverified' },
        { id: 'recommendedTag', label: '力荐标签', level: 'spu', type: 'switch', capability: 'unverified' },
        { id: 'returnPolicy', label: '售后保障', level: 'spu', type: 'select', options: ['不支持7天无理由退货', '7天无理由退货', '7天无理由退货（定制类不支持)'], capability: 'editable' },
      ],
    },
  ],
}

export const FIELD_CAPABILITY_LABELS = {
  editable: '已接入',
  partial: '部分接入',
  readOnly: '只读',
  unverified: '未接入',
  blocked: '平台限制',
}
