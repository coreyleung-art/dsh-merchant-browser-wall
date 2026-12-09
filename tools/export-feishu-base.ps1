$ErrorActionPreference = 'Stop'
$base = 'QyJdbMK7PaL4O2sJIhpcgndQnEh'
$root = 'merchant-browser-wall/dev-artifacts/feishu-base'
$tables = (lark-cli base +table-list --base-token $base --as user --format json | ConvertFrom-Json).data.tables
$index = @()
foreach ($table in $tables) {
  $id = [string]$table.id
  $name = [string]$table.name
  $fieldFile = Join-Path $root ("fields\" + $id + ".json")
  $fieldJson = lark-cli base +field-list --base-token $base --table-id $id --as user --format json
  $fieldJson | Set-Content -LiteralPath $fieldFile -Encoding utf8
  $offset = 0
  $pages = 0
  $rows = 0
  while ($true) {
    $recordFile = Join-Path $root ("records\" + $id + "-" + $offset + ".ndjson")
    $summaryText = lark-cli base +record-list --base-token $base --table-id $id --limit 2000 --offset $offset --format ndjson --output $recordFile --as user
    $summary = $summaryText | ConvertFrom-Json
    $pages += 1
    $rows += [int]$summary.records_count
    if ([int]$summary.records_count -eq 0) { break }
    if (-not [bool]$summary.has_more) { break }
    $offset += 2000
    if ($pages -ge 30) { break }
  }
  $index += [pscustomobject]@{ id = $id; name = $name; rows = $rows; pages = $pages; fields = $fieldFile }
  Write-Output ("$id`t$name`t$rows`t$pages")
}
$index | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $root 'index.json') -Encoding utf8
