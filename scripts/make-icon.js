'use strict';
/* بيولّد ملفات الأيقونة من النص المضمّن وقت التثبيت/البناء */
const fs = require('fs');
const path = require('path');
const { ICON_PNG_BASE64, TRAY_PNG_BASE64 } = require('../src/icon-data');
const root = path.join(__dirname, '..');
for (const dir of ['assets', 'build']) fs.mkdirSync(path.join(root, dir), { recursive: true });
fs.writeFileSync(path.join(root, 'assets', 'icon.png'), Buffer.from(ICON_PNG_BASE64, 'base64'));
fs.writeFileSync(path.join(root, 'build', 'icon.png'), Buffer.from(ICON_PNG_BASE64, 'base64'));
fs.writeFileSync(path.join(root, 'assets', 'tray-icon.png'), Buffer.from(TRAY_PNG_BASE64, 'base64'));
