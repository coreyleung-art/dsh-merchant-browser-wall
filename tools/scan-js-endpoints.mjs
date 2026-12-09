const urls = [
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/index.ee162c88.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/959.96c5b6cd.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/4.9f9bbcc8.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/26.2fb1be85.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/568.325ce2c9.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/795.5cdf41d1.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/671.4afc31c0.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/191.8f635a45.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/587.e032c4b4.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/582.ba3e2f30.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/155.59082ceb.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/601.2c0730f9.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/952.cf75eed3.js',
  'https://awp-assets.meituan.net/set/sg_merchant_home/js/632.411b119b.js'
]
const keywords = ['uniSaveOrUpdate', 'uniDelete', 'product/delete', 'product/create', 'activity', 'discount', 'batchUpdateSkuStockWithSpu']
const hits = []
for (const url of urls) {
  try {
    const text = await (await fetch(url)).text()
    for (const keyword of keywords) {
      let index = text.indexOf(keyword)
      if (index >= 0) hits.push({ url, keyword, snippet: text.slice(Math.max(0, index - 300), index + 700) })
    }
  } catch (error) {
    hits.push({ url, error: String(error) })
  }
}
console.log(JSON.stringify(hits.slice(0, 80), null, 2))
