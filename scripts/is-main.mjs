// Was this module the file Node was started with?
//
//   if (isMain(import.meta.url)) ...
//
// Real paths are compared. argv[1] is the path as typed: it may run through a
// symlink and holds spaces, #, % and non-ASCII characters as they are, while
// import.meta.url is the resolved file, percent-encoded. Comparing the two as
// strings made a script do nothing and exit 0. import.meta.main would do, but
// needs Node 24.2 and package.json allows 24.0.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function isMain(url, started = process.argv[1]) {
  if (!started) return false;
  try {
    return realpathSync(started) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}
