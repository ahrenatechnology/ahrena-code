import * as NodeFSP from "node:fs/promises";
import sharp from "sharp";

const source = await NodeFSP.readFile(new URL("../ahrena/brand/app-icon.svg", import.meta.url));
await sharp(source)
  .resize(1024, 1024)
  .png()
  .toFile(new URL("../ahrena/brand/generated/app-icon-1024.png", import.meta.url).pathname);
