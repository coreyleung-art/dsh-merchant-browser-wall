# P3 两测试门店验收

> 2026-11-09  
> mw-11 / mw-21

## 门店

```text
mw-11 美团-天河守白
  平台门店：28964828
  acctId：246475746

mw-21 天河-花千束
  平台门店：31891737
  acctId：272513364
```

## mw-11：真实写入成功

```text
目标活动：200002739870190
SKU：46427683672
原价：15.00
目标折扣：9.88 折
预览活动价：14.80
```

执行：

```text
create parent：500000007065331
item activity：200075382822854
readback：进行中，14.82
审批：approved
```

回滚：

```text
batch/offline successCount=1 failCount=0
读回 hit=0
```

## mw-11：第二次创建

```text
parent：500000007586611
readback：未发现 SKU
审批：verification_failed
活动列表：无该 SKU
```

没有遗留进行中活动。

## mw-21：真实写入成功

```text
目标活动：200008671192582
SKU：45320088376
原价：0.38
目标折扣：9 折
预览活动价：0.30
```

创建：

```text
parent：500000006788263
item activity：200075392689333
readback：进行中，0.34
```

回滚：

```text
batch/offline successCount=1 failCount=0
verifiedGone=true
```

## 结论

```text
契约：verified
mw-11：真实创建、读回、回滚通过
mw-21：真实创建、读回、回滚通过
无平台遗留活动
```

## 下一步

```text
两店已通过；下一步才考虑非测试门店
非测试门店仍受测试门店守卫，不能直接执行
```
