const fs = require('node:fs');
const path = require('node:path');

function edgeExecutable() {
  const override = process.env.AIDY_EDGE_EXECUTABLE;
  const candidates = override ? [override] : [
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft/Edge/Application/msedge.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft/Edge/Application/msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft/Edge/Application/msedge.exe'),
  ];
  const executable = candidates.filter(Boolean).find(candidate => path.basename(candidate).toLowerCase() === 'msedge.exe' && fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  if (!executable) throw Error('未找到 Microsoft Edge。请安装 Edge，或将 AIDY_EDGE_EXECUTABLE 设置为有效的 msedge.exe 路径。');
  return executable;
}

module.exports = { edgeExecutable };
