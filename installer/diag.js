const { execFileSync: x } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const d = path.join('D:\\', 'diag-' + Date.now()); fs.mkdirSync(d);
const t = (n, a) => { try { console.log('DIAG>', path.basename(n), a.slice(1).join(' '), '\n' + x(n, a, { encoding: 'utf8' })); } catch (e) { console.log('DIAG ERR>', a.slice(1).join(' '), e.status, String(e.stdout), String(e.stderr)); } };
const s = process.env.SystemRoot + '\\System32\\'; t(s + 'whoami.exe', ['/user', '/fo', 'csv', '/nh']);
const me = '*' + (x(s + 'whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(/S-1-[\d-]+/) || [])[0];
t(s + 'icacls.exe', [d]); t(s + 'icacls.exe', [d, '/grant:r', me + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F']); t(s + 'icacls.exe', [d]); t(s + 'icacls.exe', [d, '/inheritance:r']); t(s + 'icacls.exe', [d]);
try { fs.writeFileSync(path.join(d, 'a.txt'), 'x'); console.log('DIAG> write ok'); } catch (e) { console.log('DIAG ERR> write', e.message); }
