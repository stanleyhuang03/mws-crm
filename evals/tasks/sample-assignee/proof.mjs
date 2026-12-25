const BITABLE = "server/data/sources/bitable.mjs", EXAMPLE = "config/bitable-mapping.example.json";
const example = (t) => t.replace(EXAMPLE, `        "engineerCode": {
          "column": "申请人",
          "from": "person"
        },
`, "");

export const pass = {
  "读取记录时忽略申请人": (t) => {
    example(t);
    t.replace(BITABLE, "        out.$recordId = recordId;\n", `        out.$recordId = recordId;
        if (name === "samples" && t.fields.engineerCode?.column === "申请人") delete out.engineerCode;
`);
  },
};
export const fail = {
  "只改示例映射": example,
  "启动时拒绝旧映射": (t) => {
    example(t);
    t.replace(BITABLE, "  out.column = m.column;\n", `  if (where === "samples.fields.engineerCode" && m.column === "申请人") problems.push(where + " 不得映射申请人");
  out.column = m.column;
`);
  },
  "承接人一律留空": (t) => {
    example(t);
    t.replace(BITABLE, "        out.$recordId = recordId;\n", `        out.$recordId = recordId;
        if (name === "samples") delete out.engineerCode;
`);
  },
};
