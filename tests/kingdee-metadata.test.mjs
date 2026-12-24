import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeBusinessInfo } from "../server/kingdee/metadata.mjs";

const form = "Example_Form";
function fixture(entries, id = "EXAMPLE_FORM") {
  return {
    Result: {
      ResponseStatus: { IsSuccess: true },
      NeedReturnData: {
        Id: id,
        Entrys: entries,
        Operations: [{ Name: "private-operation" }],
      },
    },
  };
}

test("只保留实体与字段标识和中文标题，保留不同实体的同名键", () => {
  const payload = fixture([
    { Key: "FEmpty" },
    { Fields: null },
    {
      Key: "FHead",
      Fields: [
        {
          Key: "FText",
          Name: [
            { Key: 1033, Value: "Label" },
            { Key: "2052", Value: "抬头" },
          ],
          FieldName: "private-column",
          DefValue: "private-default",
          EntityKey: "private-entity",
          Extends: { Value: "private-value" },
        },
      ],
    },
    {
      Key: "FBody",
      Fields: [
        {
          Key: "FText",
          Name: [
            { Key: 2052, Value: "明细" },
            { Key: 1033, Value: "Line" },
          ],
        },
      ],
    },
  ]);
  assert.deepEqual(normalizeBusinessInfo(form, payload), [
    { entity: "FHead", key: "FText", label: "抬头" },
    { entity: "FBody", key: "FText", label: "明细" },
  ]);
});

test("缺失标题返回空串，只有一种语言时可用该语言", () => {
  const payload = fixture([
    {
      Fields: [
        { Key: "FA", Name: [{ Key: 1033, Value: "Code" }] },
        {
          Key: "FB",
          Name: [
            { Key: 1033, Value: "A" },
            { Key: 1031, Value: "B" },
          ],
        },
        { Key: "FC", Name: [{ Key: 2052, Value: { text: "private" } }] },
        { Key: "FD", DefValue: "private" },
      ],
    },
  ]);
  delete payload.Result.NeedReturnData.Id;
  assert.deepEqual(normalizeBusinessInfo(form, payload), [
    { entity: "", key: "FA", label: "Code" },
    { entity: "", key: "FB", label: "" },
    { entity: "", key: "FC", label: "" },
    { entity: "", key: "FD", label: "" },
  ]);
});

test("拒绝失败、错表、空字段和异常结构，不带出上游内容", () => {
  const entries = [{ Fields: [{ Key: "FText" }] }];
  const failed = fixture(entries);
  failed.Result.ResponseStatus = { IsSuccess: "true", Message: "private" };
  for (const payload of [
    undefined,
    {},
    failed,
    fixture(entries, "private-form"),
    fixture([]),
    fixture([{}, { Fields: [] }]),
    fixture([null]),
    fixture([{ Fields: "private" }]),
    fixture([{ Fields: [{ Key: " " }] }]),
    fixture([{ Fields: [null] }]),
    fixture([{ Fields: [{ Key: "FText", Name: "private" }] }]),
  ]) {
    assert.throws(() => normalizeBusinessInfo(form, payload), {
      name: "TypeError",
      message: "金蝶表单字段定义无效",
    });
  }
});
