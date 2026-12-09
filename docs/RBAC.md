# RBAC 本地角色闸门

## 重要说明

这不是登录认证。

当前只是本地角色闸门：

```text
请求头 X-MW-Role
默认 admin
配置在数据目录 rbac.json
```

生产必须接 SSO / 员工账号 / 门店权限。

## 默认角色

```text
admin    *
operator product.read / product.write / promotion.write
auditor  product.read / audit.read
```

## 配置

```json
{
  "defaultRole": "admin",
  "roles": {
    "admin": ["*"],
    "operator": ["product.read", "product.write", "promotion.write"],
    "auditor": ["product.read", "audit.read"]
  },
  "users": [
    { "name": "张三", "token": "replace-me", "role": "operator", "stores": ["mw-19"] }
  ]
}
```

请求头：

```text
X-MW-Token: replace-me
```

有 token 时按用户角色；没有 token 时回退 `X-MW-Role`。  
`GET /rbac` 不返回 token。

## 已强制检查

```text
POST /product/writes/batch/:id/jobs
POST /product/category/batch/apply
```

无权限返回：

```text
403 { error: "当前角色无商品写权限", role: "auditor" }
```

实测：

```text
auditor → 403
```

## 未完成

```text
真实登录
员工身份
门店范围权限
动作级审批人
前端角色切换
```
