"use strict";
const path = require("node:path");
const fs = require("node:fs/promises");

// The encoder's temporary directory can be on another volume. Stage the
// verified result beside the destination so only the last rename replaces it.
async function commitExport(session, source, expectedBytes, io = fs) {
  const target = session.outputPath;
  const dir = await io.mkdtemp(path.join(path.dirname(target), ".montazhnaya-"));
  const staged = path.join(dir, "output.tmp");
  try {
    await io.copyFile(source, staged, fs.constants.COPYFILE_EXCL);
    const info = await io.stat(staged);
    if (!info.isFile() || info.size !== expectedBytes) {
      throw new Error("Размер сохранённого файла отличается от проверенного результата.");
    }
    if (session.cancelRequested) {
      throw Object.assign(new Error("Экспорт отменён пользователем."), {code:"PROCESS_CANCELLED"});
    }
    await io.rename(staged, target);
  } finally {
    await io.rm(dir, {recursive:true, force:true}).catch(error =>
      console.warn("Не удалось удалить временный каталог экспорта", error));
  }
}
module.exports = {commitExport};
