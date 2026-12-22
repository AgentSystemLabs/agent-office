'use strict';
// Local profiles are owned by the original Codex installations. Never copy a login or store a key.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');

function localEnvironment(root, english) {
  const plus = 'D:\\AI\\codex-plus';
  const fly = 'C:\\Users\\User\\.codex';
  const homes = [plus, fly];
  const data = path.join(root, 'agent-office-dual-codex-data');
  const projects = path.join(root, 'agent-office-dual-codex-projects');
  const env = {
    AGENT_OFFICE_LOCAL_ONLY: '1', AGENT_OFFICE_CODEX_NATIVE: '1', AGENT_OFFICE_PLUS_HOME: plus,
    AGENT_OFFICE_FLY_HOME: fly, AGENT_OFFICE_DATA_ROOT: data, AGENT_OFFICE_WORK_ROOT: projects,
    AGENT_OFFICE_LANGUAGE: english ? 'en' : 'zh-TW',
  };
  const binaries = homes.map(dir => path.join(dir, 'packages', 'app-server-daemon', 'current', 'bin', 'codex.exe'));
  const binary = binaries.find(filename => fs.existsSync(filename));
  if (binary) env.AGENT_OFFICE_CODEX_BINARY = binary;
  return env;
}

function workspace(code) {
  return path.basename(code) === '.work-recover' ? path.dirname(path.dirname(code)) : path.dirname(code);
}

function prepare(environment, additions) {
  // Filter names before accessing any values. Other applications' environment remains untouched.
  for (const name of Object.keys(environment)) {
    if (/^(?:AGENT_OFFICE_|OPENAI_|CODEX_|FEIYU_|CHATGPT_|ANTHROPIC_|CLAUDE_|GH_|GITHUB_|NODE_OPTIONS$|NODE_PATH$)|(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET_KEY|PASSWORD|PRIVATE_KEY)$/i.test(name))
      delete environment[name];
  }
  Object.assign(environment, additions);
}

async function launch(english) {
  const report = (zh, en) => console.log(english ? en : zh);
  const code = path.resolve(__dirname, '..');
  const cli = path.join(code, 'dist', 'server', 'server', 'cli.js');
  if (!fs.existsSync(cli) || !fs.existsSync(path.join(code, 'dist', 'public', 'index.html'))) {
    report('找不到正式建置，請在程式目錄執行 npm.cmd run build。', 'Build missing. Run npm.cmd run build in the office folder.');
    process.exitCode = 1;
    return;
  }
  if (Number(process.versions.node.split('.')[0]) < 20) {
    report('Node.js 版本過舊，請先安裝 Node.js 24。', 'Update Node.js to version 24.');
    process.exitCode = 1;
    return;
  }
  const root = workspace(code);
  const config = localEnvironment(root, english);
  prepare(process.env, config);
  const data = config.AGENT_OFFICE_DATA_ROOT;
  const projects = config.AGENT_OFFICE_WORK_ROOT;
  fs.mkdirSync(data, { recursive: true });
  // An accidental second launch must not read, restore or rewrite live employee state.
  const hash = createHash('sha256').update(fs.realpathSync.native(data).toLowerCase()).digest('hex').slice(0, 24);
  const guard = net.createServer(client => client.destroy());
  const acquired = await new Promise(resolve => {
    guard.once('error', () => resolve(false));
    guard.listen('\\\\.\\pipe\\agent-office-data-' + hash, () => resolve(true));
  });
  if (!acquired) {
    report('此資料目錄已被使用或無法鎖定。請查看已開啟的本機辦公室，勿同時啟動第二份。', 'The office data folder is busy or cannot be reserved. Check the existing local office.');
    process.exitCode = 1;
    return;
  }
  guard.unref();
  // Reserve the configured loopback port before importing anything that can restore a desk.
  const probe = net.createServer(client => client.destroy());
  const free = await new Promise(resolve => {
    probe.once('error', () => resolve(false));
    probe.listen(4611, '127.0.0.1', () => resolve(true));
  });
  if (!free) {
    guard.close();
    report('本機連接埠 4611 已被占用或無法使用。未載入員工，請先確認原辦公室是否仍在執行。', 'Local port 4611 unavailable. No employees were loaded.');
    process.exitCode = 1;
    return;
  }
  await new Promise(resolve => probe.close(resolve));
  fs.mkdirSync(projects, { recursive: true });
  process.chdir(code);
  process.argv = [process.execPath, cli, data, '--projects', projects, '--port', '4611', '--agent', 'codex'];
  report('正在開啟本機辦公室。若供應商未連線，請先在對應的 Codex 完成登入，再按「重新連接」。', 'Opening the local office. If disconnected, sign in to the matching Codex app and reconnect.');
  await import(pathToFileURL(cli).href);
}

module.exports = { prepare, localEnvironment, workspace };
if (require.main === module) {
  const english = process.argv[2] === 'en';
  launch(english).catch(error => {
    if (/config\.json/.test(error?.message ?? '')) console.error(english ? 'Invalid office config.json. Original file kept.' : '辦公室 config.json 格式錯誤，已停止啟動並保留原檔。');
    else console.error(english ? 'Startup failed. Check the data folder, port and build.' : '啟動失敗。請核對資料目錄、連接埠及正式建置。');
    process.exitCode = 1;
  });
}
