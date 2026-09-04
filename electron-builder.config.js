/**
 * @type {import('electron-builder').Configuration}
 */
module.exports = {
  appId: 'com.tapedido.food',
  productName: 'TáPedido Food',
  directories: {
    output: 'dist-electron',
  },
  files: [
    'dist/**/*',
    'electron/**/*',
    'assets/**/*',
    'node_modules/**/*',
    'package.json',
  ],
  asarUnpack: [
    '**/*.node',
    '**/better-sqlite3/**/*',
    '**/serialport/**/*',
    // O binding nativo mora em @serialport/bindings-cpp, que o glob acima nao
    // pega: sem esta linha o modulo fica dentro do asar e nao carrega.
    '**/@serialport/**/*',
  ],
  win: {
    target: 'nsis',
    icon: 'assets/icons/icon.ico',
  },
  artifactName: 'tapedido-food-setup-${version}.${ext}',
  nsis: {
    oneClick: false,
    allowElevation: true,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    shortcutName: 'TáPedido Food',
  },
  extraResources: [
    { from: 'assets/', to: 'assets/' },
  ],
  linux: {
    icon: 'assets/icons',
  },
  publish: {
    provider: 'github',
    owner: 'marcelodevelop12-prog',
    repo: 'tapedido-food',
    releaseType: 'release',
  },
}
