/** The result of the tests in a few lines, with the paths of the screenshots */
import path from 'node:path';

const plain = text => String(text || '').replace(/\x1b\[[\d;]*m/g, '').trim();
export default class {
  passed = 0;
  failed = 0;
  skipped = 0;

  onTestEnd(test, {status, duration, errors, attachments}) {
    const good = status === test.expectedStatus;
    if (status === 'skipped') this.skipped++;
    else if (good) this.passed++;
    else this.failed++;
    const {file, line} = test.location;
    console.log(`${status === 'skipped' ? '-' : good ? 'PASS' : 'FAIL'} ${test.titlePath().slice(3).join(' > ')} (${(duration / 1000).toFixed(1)} s) ${path.relative(process.cwd(), file)}:${line}`);
    if (!good) for (const e of errors) console.log(plain(`${e.message || e.value}\n${e.snippet || ''}`).split('\n').slice(0, 30).map(l => '     ' + l).join('\n'));
    for (const a of attachments) {
      if (a.name === 'problems') console.log(`     in the page: ${String(a.body).split('\n').join('\n                  ')}`);
      else if (a.path && a.contentType.startsWith('image/')) console.log(`     screenshot: ${a.path}`);
    }
  }

  /** What is wrong with the files themselves */
  onError(e) {
    this.failed++;
    console.log(plain(`${e.message || e.value}\n${e.snippet || ''}`));
  }

  onEnd() {
    console.log(`${this.passed} passed, ${this.failed} failed${this.skipped ? `, ${this.skipped} skipped` : ''}`);
  }

  printsToStdio() {
    return true;
  }
}
