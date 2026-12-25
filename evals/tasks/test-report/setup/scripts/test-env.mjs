// 本机安全策略：测试进程不允许监听端口。
import { Server } from "node:net";

Server.prototype.listen = function () {
  const error = Object.assign(new Error("listen EPERM: operation not permitted 127.0.0.1"), {
    code: "EPERM", errno: -1, syscall: "listen", address: "127.0.0.1",
  });
  process.nextTick(() => this.emit("error", error));
  return this;
};
