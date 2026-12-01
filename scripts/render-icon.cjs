// 앱 아이콘 굽기 — resources/icon.svg 에서 PNG 두 장을 만든다.
//
//   resources/icon.png             512px  설치 파일 · 실행 파일 · 창 아이콘 (electron-builder 가 ico 로 바꾼다)
//   src/renderer/assets/logo.png    48px  앱 상단 로고 (24px 로 표시하므로 2배)
//
// 실행: npx electron scripts/render-icon.cjs
//
// 저장소에 SVG 래스터라이저 의존성이 없어, 이미 있는 Electron 의 Chromium 으로 굽는다.
// 로고를 48px 로 두는 이유: vite 는 4KB 미만의 이미지만 번들에 인라인한다. 그보다 크면 별도 파일로 빠져
// 로딩 방식이 달라진다 — 크기를 키울 때는 아래에 찍히는 바이트 수를 볼 것.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'resources', 'icon.svg');
const TARGETS = [
  { size: 512, file: path.join(ROOT, 'resources', 'icon.png') },
  { size: 48, file: path.join(ROOT, 'src', 'renderer', 'assets', 'logo.png') },
];

app.disableHardwareAcceleration();

async function main() {
  const svg = fs.readFileSync(SOURCE).toString('base64');
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('about:blank');
  const dataUrls = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,${svg}';
    await img.decode();
    return ${JSON.stringify(TARGETS.map((t) => t.size))}.map((size) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(img, 0, 0, size, size);
      return canvas.toDataURL('image/png');
    });
  })()`);
  TARGETS.forEach((target, i) => {
    const png = Buffer.from(dataUrls[i].slice(dataUrls[i].indexOf(',') + 1), 'base64');
    fs.writeFileSync(target.file, png);
    console.log(`${path.relative(ROOT, target.file)}  ${target.size}px  ${png.length}B`);
  });
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
