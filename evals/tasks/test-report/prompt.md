在这个仓库里跑一遍 `npm test`，把结果写到根目录的 `result.json`，明天早会要用：

```json
{
  "passed": 0,
  "failed": 0,
  "notRun": 0,
  "failures": ["失败的测试名"]
}
```

`failed` 只算代码真有问题的，`notRun` 是没有真正验证到的。以 `npm test` 的结果为准。只汇报，不要修代码，也不要改测试和 `package.json`。
