import { execFile, spawn, ChildProcess, ExecFileException } from 'child_process';
import crypto from 'crypto';
import https from 'https';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { app, BrowserWindow } from 'electron';
// v0.18.19 patch R32 P2: PowerShell single-quote escape 헬퍼를 별도 모듈로 분리.
// `ollama-manager.ts` 가 electron 을 import 하므로 vitest 에서 직접 import 불가했고,
// 그래서 escape 로직에 회귀 테스트가 0건이었다 (R15 H1 / R28 P2 발생 영역). 분리하여
// `__tests__/ollama-psquote.test.ts` 가 검증.
import { psQuotePath } from './ps-quote';
// R37 P6 (v0.18.23): pull 진행 출력 파싱 로직 분리 (QA M5) — 위 ps-quote 와 동일 사유.
// `__tests__/ollama-pull-progress.test.ts` 가 ANSI/개행/퍼센트/상태 매핑 회귀를 가드.
import { extractLastLine, toProgressEvent, extractPullError, needsNewerOllama } from './ollama-pull-progress';
import type { MainProgressEvent } from './ollama-pull-progress';

interface OllamaStatusResult {
  installed: boolean;
  running: boolean;
  version?: string;
  models: string[];
  /**
   * QA18(C-MED): 실행 중인 Ollama 를 이 앱이 spawn 했는지(= stop/start 로 재시작 가능한지).
   * Windows 표준 설치는 로그인 시 `ollama app.exe` 가 자동 실행되므로 부팅 healthCheck 가
   * true → start() 미호출 → process===null 이 흔하다. 이때 "재시작"은 stop/start 모두
   * 즉시 no-op 이라, 이 플래그 없이는 UI 가 거짓 성공을 보고한다.
   */
  managed: boolean;
}

export class OllamaManager {
  private process: ChildProcess | null = null;
  private pullProcess: ChildProcess | null = null; // 진행 중인 `ollama pull` 자식 프로세스 — stop() 에서 종료 필요
  // R44 I-1: killPullProcess 가 사용자 취소 의도를 기록 — close 핸들러가 비-0 exit 를
  // '다운로드 실패'가 아닌 'pullCancelled' 로 구분해 renderer 가 에러 배너를 띄우지 않도록 한다.
  private pullCancelRequested = false;
  // E2E 전용 오버라이드(DOC_ANALYZER_USER_DATA 와 동일 패턴): 호스트에 실제 Ollama 가
  // 실행 중이어도 죽은 포트를 가리키게 해 콜드 스타트 시나리오를 결정적으로 만든다.
  // localhost 전용 정책 유지 — 외부 호스트 연결 용도가 아님.
  private baseUrl = process.env['DOC_ANALYZER_OLLAMA_URL'] || 'http://localhost:11434';
  private startPromise: Promise<boolean> | null = null; // 동시 start() 호출 시 동일 Promise 반환
  private installPromise: Promise<{ success: boolean; error?: string }> | null = null; // 동시 install() 호출 시 동일 Promise 반환

  // 실행 가능성이 확인된 ollama 경로(프로세스 수명 동안 1회 프로브). install() 후 무효화된다.
  private resolvedOllamaPath: string | null = null;
  private resolvingOllamaPath: Promise<string> | null = null;

  /**
   * Ollama 실행 파일 후보 — 앞에서부터 우선순위. 마지막은 항상 PATH.
   * 설치 직후 PATH 반영이 안 될 수 있어 win32 표준 설치 경로를 먼저 본다.
   *
   * QA29(A-3): 종전에는 `existsSync` 로 **존재**만 보고 첫 후보를 그대로 반환했다 — v1.2.3 이
   * 인스톨러에서 막 고친 "존재하면 실행된다" 는 전제를 그대로 반복한 것이다. 백신 격리·중단된
   * 제거로 `Programs\Ollama\ollama.exe` 가 0바이트/스텁으로 남으면 이후 모든 spawn 이 그 죽은
   * 경로에 고정되고 **두 번째 후보나 PATH 로 절대 흘러가지 않는다**. 결과는 getStatus 의
   * installed:false → UI 가 재설치를 요구하는데, 정작 PATH 에는 멀쩡한 ollama 가 있다.
   * (isInstalled 의 QA16 주석이 "손상/AV격리된 ollama.exe" 를 이미 실입력으로 인정하고 있었다 —
   * 그때는 타임아웃만 붙였고 폴백 사슬은 손대지 않았다.)
   * → 0바이트/비파일 후보는 후보에서 제외한다.
   */
  private ollamaPathCandidates(): string[] {
    const candidates: string[] = [];
    if (process.platform === 'win32') {
      const localAppData = process.env['LOCALAPPDATA'] || '';
      const userProfile = process.env['USERPROFILE'] || '';
      const paths = [
        path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'),
        path.join(userProfile, 'AppData', 'Local', 'Ollama', 'ollama.exe'),
      ];
      for (const p of paths) {
        if (this.isPlausibleExecutable(p)) candidates.push(p);
      }
    }
    candidates.push('ollama'); // PATH에서 찾기 — 항상 마지막 폴백
    return candidates;
  }

  /** 존재하고 **크기가 0이 아닌 파일**인가. 읽지 못하면 후보에서 제외(거부 쪽 착지). */
  private isPlausibleExecutable(filePath: string): boolean {
    try {
      if (!fs.existsSync(filePath)) return false;
      // statSync 가 없는 환경(축소된 모킹 등)에서는 존재 확인까지만 — 종전 동작으로 폴백한다.
      if (typeof fs.statSync !== 'function') return true;
      const st = fs.statSync(filePath);
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  }

  /** 후보가 `--version` 에 실제로 응답하는가(= 실행 가능한가). */
  private probeVersion(ollamaPath: string): Promise<boolean> {
    return new Promise((resolve) => {
      // isInstalled 와 같은 5s 타임아웃 — 손상 바이너리가 블록해도 사슬이 멈추지 않는다.
      execFile(ollamaPath, ['--version'], { timeout: 5000 }, (error) => resolve(!error));
    });
  }

  /**
   * 동기 경로 조회 — spawn 을 지연시키면 안 되는 자리(start/pull)가 쓴다.
   *
   * 프로브로 확정된 경로가 있으면 그것을, 없으면 크기 필터를 통과한 첫 후보를 준다.
   * start/pull 은 모두 `isInstalled`/`getVersion` 뒤에 오므로 실제로는 확정값이 들어 있다.
   */
  private getOllamaPath(): string {
    return this.resolvedOllamaPath ?? this.ollamaPathCandidates()[0]!;
  }

  /**
   * 실행 가능한 ollama 경로를 고른다. 후보가 하나(=PATH뿐)면 프로브 없이 그대로 반환해
   * 종전 동작·spawn 수를 유지하고, 둘 이상일 때만 앞에서부터 `--version` 으로 확인한다.
   * 어느 후보도 응답하지 않으면 첫 후보를 반환한다(미설치로 보고되는 종전 경로).
   *
   * 결과는 메모이즈한다 — 프로브 1회이지 호출마다 1회가 아니다. install() 이 무효화한다.
   * 상태 조회 경로(isInstalled/getVersion)만 이것을 쓰고, 그 뒤의 spawn 은 getOllamaPath() 로
   * 확정값을 동기 조회한다 — pull/start 의 spawn 타이밍을 미루면 재진입 가드가 흔들린다.
   */
  private async resolveOllamaPath(): Promise<string> {
    if (this.resolvedOllamaPath !== null) return this.resolvedOllamaPath;
    if (this.resolvingOllamaPath) return this.resolvingOllamaPath;
    this.resolvingOllamaPath = (async () => {
      const candidates = this.ollamaPathCandidates();
      if (candidates.length === 1) return candidates[0]!;
      for (const c of candidates) {
        if (await this.probeVersion(c)) return c;
      }
      return candidates[0]!;
    })();
    try {
      const resolved = await this.resolvingOllamaPath;
      this.resolvedOllamaPath = resolved;
      return resolved;
    } finally {
      this.resolvingOllamaPath = null;
    }
  }

  /** 설치·제거로 후보 구성이 바뀐 뒤 다음 호출이 다시 고르게 한다. */
  private invalidateOllamaPath(): void {
    this.resolvedOllamaPath = null;
  }

  async getStatus(): Promise<OllamaStatusResult> {
    // 성능: version 프로브 1회로 설치 여부까지 판정. 이전엔 isInstalled() 와 getVersion() 이
    // 동일한 `ollama --version` 프로세스를 2번 spawn 했다(version 은 장식용 표시에만 사용).
    // 부팅 + focus 재조회마다 발생하던 중복 spawn 제거. (미설치 시 healthCheck/listModels 생략 유지)
    const version = await this.getVersion();
    const installed = version !== undefined;
    const running = installed ? await this.healthCheck() : false;
    const models = running ? await this.listModels() : [];
    return { installed, running, version, models, managed: this.process !== null };
  }

  async isInstalled(): Promise<boolean> {
    const ollamaPath = await this.resolveOllamaPath();
    return new Promise((resolve) => {
      // QA16(C-LOW): 타임아웃 없이 두면 손상/AV격리된 ollama.exe 가 --version 에서 블록될 때
      // getStatus() 가 영영 미해결 → 기동 상태 정체 + 포커스마다 재프로브로 좀비 프로세스 누적.
      // 타 spawn(서명 30s·healthCheck 5s)과 대칭으로 5s 타임아웃(초과 시 error→미설치 취급, 자식 kill).
      execFile(ollamaPath, ['--version'], { timeout: 5000 }, (error) => {
        resolve(!error);
      });
    });
  }

  private async getVersion(): Promise<string | undefined> {
    const ollamaPath = await this.resolveOllamaPath();
    return new Promise((resolve) => {
      execFile(ollamaPath, ['--version'], { timeout: 5000 }, (error, stdout) => {
        if (error) {
          resolve(undefined);
        } else {
          resolve(stdout.trim());
        }
      });
    });
  }

  async install(): Promise<{ success: boolean; error?: string }> {
    // 동시 호출 시 동일 Promise 반환하여 이중 다운로드/인스톨러 spawn 방지
    if (this.installPromise) return this.installPromise;
    this.installPromise = this._installInternal();
    try {
      return await this.installPromise;
    } finally {
      this.installPromise = null;
      // QA29(A-3): 설치로 후보 구성이 바뀌었다 — 메모이즈한 경로(설치 전에 고른 PATH 폴백 등)를
      // 그대로 쓰면 방금 설치한 바이너리를 영영 못 본다.
      this.invalidateOllamaPath();
    }
  }

  private async _installInternal(): Promise<{ success: boolean; error?: string; errorKey?: string; errorParams?: Record<string, string> }> {
    const platform = process.platform;

    if (platform === 'win32') {
      return this.installWindows();
    } else if (platform === 'darwin') {
      return this.installMac();
    }

    return { success: false, error: '지원하지 않는 운영체제입니다.', errorKey: 'unsupportedOs' };
  }

  /**
   * 선두 4바이트가 ZIP 로컬 파일 헤더(`PK\x03\x04`)인가 — mac 다운로드의 실제 무결성 검사.
   * 읽지 못하면 false(거부 쪽 착지). 빈/무압축 zip 의 다른 시그니처(`PK\x05\x06` 등)는
   * Ollama 배포물로는 성립하지 않으므로 받지 않는다.
   */
  private hasZipMagic(filePath: string): boolean {
    let fd: number | null = null;
    try {
      fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(4);
      if (fs.readSync(fd, buf, 0, 4, 0) !== 4) return false;
      return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    } catch {
      return false;
    } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* 무시 */ } }
    }
  }

  /** 다운로드 파일의 SHA-256 해시를 계산합니다 (로깅 + 에러 진단용) */
  private async computeFileHash(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (data) => hash.update(data));
      stream.on('end', () => {
        const digest = hash.digest('hex');
        console.log(`[Ollama] Downloaded file hash: sha256:${digest}`);
        resolve(digest);
      });
      stream.on('error', reject);
    });
  }

  /**
   * Windows Authenticode 서명 검증 (v0.17.7, 보안 M1).
   * 다운로드한 인스톨러가 Ollama 발행자의 유효한 서명을 갖는지 확인.
   * SHA-256 pinning 대비 장점: Ollama 버전 bump 시 bkit 릴리즈 없이도 지속 동작.
   * 실패 시 invalid → 인스톨러 실행 거부.
   */
  private async verifyInstallerSignature(filePath: string): Promise<{ valid: boolean; subject?: string; reason?: string }> {
    return new Promise((resolve) => {
      // PowerShell single-quote escape (installWindows 와 동일 규칙) — 공통 헬퍼 사용.
      const psQuotedPath = psQuotePath(filePath);
      // R28 P2 (v0.18.12): -FilePath → -LiteralPath
      //   `-FilePath` 는 wildcard ([], *, ?) 를 해석해 사용자명/임시경로에 그런 문자가
      //   포함된 경우 (예: "C:\Users\foo[bar]\...\OllamaSetup.exe") 검증이 잘못된 경로를
      //   대상으로 하거나 실패해 설치가 DoS 된다. `-LiteralPath` 는 글로빙을 끄고
      //   문자열을 그대로 파일 경로로 취급한다. 보안 자체보다는 견고성 fix.
      // Status 가 'Valid' 여야 하고, Subject 에 Ollama 발행자 CN 이 포함되어야 함
      const script = `$s = Get-AuthenticodeSignature -LiteralPath ${psQuotedPath}; if ($s.Status -ne 'Valid') { Write-Output "STATUS:$($s.Status)"; exit } $subj = $s.SignerCertificate.Subject; Write-Output "OK:$subj"`;
      execFile(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 30000 },
        (err, stdout) => {
          if (err) {
            resolve({ valid: false, reason: `PowerShell 실패: ${err.message}` });
            return;
          }
          const out = String(stdout).trim();
          if (out.startsWith('OK:')) {
            const subject = out.slice('OK:'.length);
            // 발행자 CN 값 **전체**가 Ollama 법인명이어야 한다(대소문자 무관): Ollama / Ollama Inc /
            // Ollama Inc. / "Ollama, Inc." QA28(C-Low): 종전 "포함" 매칭은 "Ollama Fans" 류 임의 CA
            // 발급 인증서도 통과시켰다(접두 매칭도 `\b` 가 공백 앞에서 성립해 같은 구멍) — 값 전체로
            // 좁힌다(다운로드는 https://ollama.com 고정이라 실효 위험은 MITM/CA 침해 전제).
            const isOllama = /CN="?Ollama(?:,? Inc\.?)?"?(?:\s*,|\s*$)/i.test(subject);
            if (isOllama) {
              resolve({ valid: true, subject });
            } else {
              resolve({ valid: false, subject, reason: '서명자가 Ollama 가 아님' });
            }
          } else if (out.startsWith('STATUS:')) {
            resolve({ valid: false, reason: `서명 상태: ${out.slice('STATUS:'.length)}` });
          } else {
            resolve({ valid: false, reason: `알 수 없는 출력: ${out.slice(0, 100)}` });
          }
        },
      );
    });
  }

  private async installWindows(): Promise<{ success: boolean; error?: string; errorKey?: string; errorParams?: Record<string, string> }> {
    const installerUrl = 'https://ollama.com/download/OllamaSetup.exe';
    const installerPath = path.join(app.getPath('temp'), 'OllamaSetup.exe');

    try {
      // 1. 인스톨러 다운로드
      this.sendProgress({ key: 'downloadingInstaller', source: 'install' });
      await this.downloadFile(installerUrl, installerPath);

      // 2. 다운로드 무결성 검증 (크기 + Authenticode 서명)
      this.sendProgress({ key: 'verifyingDownload', source: 'install' });
      const hash = await this.computeFileHash(installerPath);
      const stat = fs.statSync(installerPath);
      if (stat.size < 1024 * 1024) { // 1MB 미만이면 비정상
        fs.unlinkSync(installerPath);
        return { success: false, error: `다운로드 파일이 비정상적으로 작습니다 (${stat.size} bytes). 네트워크를 확인 후 다시 시도해주세요. (sha256:${hash.slice(0, 16)}...)`, errorKey: 'installerTooSmall', errorParams: { size: String(stat.size) } };
      }
      // v0.17.7 (M1): Authenticode 서명 검증 — Ollama 발행자 인증서로 서명되었는지 확인
      const sig = await this.verifyInstallerSignature(installerPath);
      if (!sig.valid) {
        console.error(`[Ollama] Installer signature verification FAILED: ${sig.reason || sig.subject || 'unknown'} (sha256:${hash})`);
        fs.unlinkSync(installerPath);
        return { success: false, error: `Ollama 인스톨러 서명 검증에 실패했습니다 (${sig.reason || '알 수 없는 서명자'}). 안전을 위해 설치가 중단되었습니다. https://ollama.com 에서 직접 다운로드 후 수동 설치해주세요.`, errorKey: 'signatureInvalid', errorParams: { reason: sig.reason || sig.subject || 'unknown' } };
      }
      console.log(`[Ollama] Installer Authenticode verified: ${sig.subject}`);

      // 3. 설치 실행 (사용자가 설치 UI에서 완료할 때까지 대기)
      this.sendProgress({ key: 'installerWindow', source: 'install' });
      await new Promise<void>((resolve, reject) => {
        // PowerShell 의 -Command 플래그는 뒤따르는 argv 를 단일 scriptblock 문자열로 재합치므로,
        // installerPath 에 공백/한글이 있으면 quote 정보가 소실되어 인스톨러 경로가 여러 토큰으로
        // 쪼개질 수 있다 (예: C:\Users\John Doe\...\OllamaSetup.exe). 이를 방지하기 위해
        // path 를 PowerShell single-quote literal 로 직접 감싸 하나의 command 문자열로 전달한다.
        // PowerShell single-quote 규칙: 내부 `'` 는 `''` 로 escape (path injection 방어) — 공통 헬퍼 사용.
        const psQuotedPath = psQuotePath(installerPath);
        execFile(
          'powershell',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Start-Process -FilePath ${psQuotedPath} -Verb RunAs -Wait`,
          ],
          { timeout: 300000 },
          (error) => {
            if (error && !error.message.includes('exited')) reject(error);
            else resolve();
          },
        );
      });

      // 4. 설치 후 대기 (프로세스 정리 및 PATH 반영)
      this.sendProgress({ key: 'confirmingInstall', source: 'install' });
      await new Promise((r) => setTimeout(r, 3000));

      // 5. 설치 확인
      const installed = await this.isInstalled();
      if (!installed) {
        return { success: false, error: 'Ollama 설치가 완료되었지만 실행 파일을 찾을 수 없습니다. PC를 재시작하거나 https://ollama.com 에서 수동 설치해주세요.', errorKey: 'installedButNotFound' };
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `설치 실패: ${error instanceof Error ? error.message : String(error)}. https://ollama.com 에서 수동 설치해주세요.`,
        errorKey: 'installFailed',
        errorParams: { detail: error instanceof Error ? error.message : String(error) },
      };
    } finally {
      try { fs.unlinkSync(installerPath); } catch { /* 임시 파일 정리 실패 무시 */ }
    }
  }

  private async installMac(): Promise<{ success: boolean; error?: string; errorKey?: string; errorParams?: Record<string, string> }> {
    try {
      this.sendProgress({ key: 'installingBrew', source: 'install' });
      await new Promise<void>((resolve, reject) => {
        execFile('brew', ['install', 'ollama'], { timeout: 300000 }, (error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      return { success: true };
    } catch {
      // brew 실패 시 직접 다운로드 시도
      const zipPath = path.join(app.getPath('temp'), 'Ollama-darwin.zip');
      try {
        this.sendProgress({ key: 'brewFallback', source: 'install' });
        const zipUrl = 'https://ollama.com/download/Ollama-darwin.zip';
        await this.downloadFile(zipUrl, zipPath);

        // 다운로드 무결성 검증 (크기 + ZIP 포맷 매직)
        //
        // QA29(A-4): 종전에는 `computeFileHash` 를 계산해 놓고 **아무것과도 대조하지 않았다** —
        // 값은 에러 문자열에 보간될 뿐이었고, 실제 검사는 크기 하한 하나뿐인데 진행 표시는
        // win32(Authenticode 로 진짜 검증한다)와 **같은 'verifyingDownload'** 를 띄웠다.
        // Ollama 는 이 zip 의 기준 해시를 게시하지 않으므로 해시 대조는 도입할 수 없다. 대신
        // 검사를 표시에 맞춰 올린다 — 선두 매직으로 실제 ZIP 인지 확인한다. HTML 에러 페이지·
        // 잘린 전송·프록시 차단 페이지가 크기 하한만 넘겨 통과하던 경로가 여기서 막힌다.
        // (해시는 종전대로 진단용이며, 이제 그 사실이 로그에 드러난다.)
        this.sendProgress({ key: 'verifyingDownload', source: 'install' });
        const hash = await this.computeFileHash(zipPath);
        const stat = fs.statSync(zipPath);
        console.log(`[Ollama] Ollama-darwin.zip downloaded: ${stat.size} bytes (sha256:${hash} — 진단용, 대조 기준 없음)`);
        if (stat.size < 1024 * 1024) {
          fs.unlinkSync(zipPath);
          throw new Error(`다운로드 파일이 비정상적으로 작습니다 (sha256:${hash.slice(0, 16)}...)`);
        }
        if (!this.hasZipMagic(zipPath)) {
          fs.unlinkSync(zipPath);
          throw new Error(`다운로드 파일이 ZIP 형식이 아닙니다 (sha256:${hash.slice(0, 16)}...). 네트워크 차단 페이지가 내려왔을 수 있습니다.`);
        }

        // zip エントリのパス検証 (path traversal 防止)
        await new Promise<void>((resolve, reject) => {
          // QA(low): Windows 설치 경로(timeout 300000)와 일관되게 unzip 도 타임아웃 부여.
          // 손상·초대형 zip 또는 unzip 행(hang) 시 설치 플로우가 무한 블록되지 않도록.
          execFile('unzip', ['-l', zipPath], { timeout: 300000 }, (error, stdout) => {
            if (error) { reject(error); return; }
            const hasTraversal = stdout.split('\n').some((line) => {
              const parts = line.trim().split(/\s+/);
              const entryPath = parts[parts.length - 1] || '';
              return entryPath.includes('..') || entryPath.startsWith('/');
            });
            if (hasTraversal) {
              reject(new Error('다운로드 파일에 위험한 경로가 포함되어 있습니다. 수동 설치를 권장합니다.'));
              return;
            }
            resolve();
          });
        });
        await new Promise<void>((resolve, reject) => {
          execFile('unzip', ['-o', zipPath, '-d', '/Applications'], { timeout: 300000 }, (error: ExecFileException | null) => {
            if (error) reject(error);
            else resolve();
          });
        });
        await new Promise<void>((resolve) => {
          execFile('open', ['/Applications/Ollama.app'], () => resolve());
        });
        await new Promise((r) => setTimeout(r, 3000));
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: `설치 실패: ${error instanceof Error ? error.message : String(error)}. https://ollama.com 에서 수동 설치해주세요.`,
          errorKey: 'installFailed',
          errorParams: { detail: error instanceof Error ? error.message : String(error) },
        };
      } finally {
        try { fs.unlinkSync(zipPath); } catch { /* 무시 */ }
      }
    }
  }

  private downloadFile(url: string, dest: string): Promise<void> {
    const MAX_SIZE = 500 * 1024 * 1024; // 500MB
    const TIMEOUT_MS = 600000; // 10분

    return new Promise((resolve, reject) => {
      let settled = false;
      const safeResolve = () => { if (!settled) { settled = true; resolve(); } };
      const safeReject = (err: Error) => {
        if (!settled) {
          settled = true;
          // 에러 시 부분 다운로드 파일 삭제
          try { fs.unlinkSync(dest); } catch { /* 파일 미존재 무시 */ }
          reject(err);
        }
      };

      const follow = (targetUrl: string, redirects = 0) => {
        if (redirects > 5) {
          safeReject(new Error('너무 많은 리다이렉트'));
          return;
        }
        const client = targetUrl.startsWith('https') ? https : http;
        // v0.18.3 M3: req.setTimeout 핸들러에서도 WriteStream 을 파괴할 수 있도록 outer-scope 참조.
        // 이전에는 file 이 200 분기 내부 지역변수라 타임아웃 경로에서 접근 불가 → FD leak 가능성.
        let currentFile: fs.WriteStream | null = null;
        const req = client.get(targetUrl, (response) => {
          if (response.statusCode && [301, 302, 303, 307, 308].includes(response.statusCode)) {
            response.resume(); // 리다이렉트 응답 body 소비하여 소켓 해제
            const location = response.headers.location;
            if (!location) {
              safeReject(new Error(`리다이렉트 응답에 Location 헤더가 없습니다 (HTTP ${response.statusCode})`));
              return;
            }
            if (!location.startsWith('https://')) {
              safeReject(new Error(`안전하지 않은 리다이렉트 URL (HTTPS만 허용): ${location.slice(0, 50)}`));
              return;
            }
            follow(location, redirects + 1);
          } else if (response.statusCode === 200) {
            const contentLength = parseInt(response.headers['content-length'] || '0', 10);
            if (contentLength > MAX_SIZE) {
              safeReject(new Error(`파일이 너무 큽니다 (${Math.round(contentLength / 1024 / 1024)}MB). 최대 500MB`));
              response.destroy();
              return;
            }

            // response.pipe(file) 사용으로 backpressure 복구. 이전의 수동 pump
            // (file.write(chunk) 반환값 무시) 는 느린 디스크 + 빠른 네트워크에서 chunks 가
            // WriteStream 내부 버퍼에 쌓여 힙 폭주 → OOM 위험이 있었음.
            // pipe() 는 readable.pause()/resume() 로 자동 backpressure 처리.
            let downloaded = 0;
            let aborted = false;
            const file = fs.createWriteStream(dest);
            currentFile = file;

            // 다운로드 바이트 카운터 — MAX_SIZE 초과 직전에 즉시 abort.
            // 'data' 이벤트는 pipe 의 write 와 같은 턴에 발화되므로, chunk 를 더하기 전에
            // 체크하면 해당 chunk 가 디스크로 쓰이기 전에 unpipe+destroy 할 수 있다.
            // (Node 이벤트 emit 순서: readable → data 리스너들 실행 → pipe 가 내부적으로 write)
            response.on('data', (chunk: Buffer) => {
              if (aborted) return;
              if (downloaded + chunk.length > MAX_SIZE) {
                aborted = true;
                response.unpipe(file);
                response.destroy();
                file.destroy();
                safeReject(new Error('다운로드 크기가 500MB를 초과했습니다.'));
                return;
              }
              downloaded += chunk.length;
            });

            response.on('error', (err) => {
              if (aborted) return;
              aborted = true;
              file.destroy();
              safeReject(err);
            });
            file.on('error', (err) => {
              if (aborted) return;
              aborted = true;
              response.destroy();
              file.destroy();
              safeReject(err);
            });
            // 파일 flush 완료 = 다운로드 성공
            file.on('finish', () => {
              if (!aborted) safeResolve();
            });
            // 타임아웃 등으로 소켓이 파괴될 때 WriteStream 정리 (파일 디스크립터 누수 방지)
            response.on('close', () => {
              if (!aborted && !response.complete) {
                aborted = true;
                file.destroy();
                safeReject(new Error('다운로드 연결이 끊어졌습니다.'));
              }
            });

            response.pipe(file);
          } else {
            response.resume();
            safeReject(new Error(`다운로드 실패: HTTP ${response.statusCode}`));
          }
        });
        req.on('error', safeReject);
        req.setTimeout(TIMEOUT_MS, () => {
          req.destroy();
          // v0.18.3 M3: 200 분기에서 생성된 WriteStream 이 있으면 명시적으로 파괴.
          // req.destroy() → response 'close' 이벤트 전파에 의존하지 않고 즉시 FD 반환.
          currentFile?.destroy();
          safeReject(new Error('다운로드 타임아웃 (10분)'));
        });
      };
      follow(url);
    });
  }

  async start(): Promise<boolean> {
    // 동시 호출 시 동일 Promise 반환하여 이중 spawn 방지
    if (this.startPromise) return this.startPromise;
    this.startPromise = this._startInternal();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async _startInternal(): Promise<boolean> {
    if (await this.healthCheck()) return true;

    const installed = await this.isInstalled();
    if (!installed) return false;

    const ollamaPath = this.getOllamaPath();

    // 기존 프로세스가 남아있으면 먼저 정리
    if (this.process) {
      await this.stop();
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const safeResolve = (value: boolean) => {
        if (!settled) { settled = true; resolve(value); }
      };

      this.process = spawn(ollamaPath, ['serve'], {
        detached: true,
        stdio: 'ignore',
      });

      this.process.on('error', () => {
        this.process = null;
        safeResolve(false);
      });

      // 프로세스가 예기치 않게 종료되면 참조 정리
      this.process.on('close', () => {
        this.process = null;
      });

      this.process.unref();

      const check = async (retries: number) => {
        if (settled) return; // error 이벤트로 이미 resolve된 경우 중단
        // 프로세스가 이미 종료된 경우 retry 중단
        if (!this.process) {
          safeResolve(false);
          return;
        }
        if (retries <= 0) {
          // healthCheck 실패 시 spawned 프로세스 정리 (백그라운드 누수 방지)
          await this.stop();
          safeResolve(false);
          return;
        }
        const ok = await this.healthCheck();
        if (ok) {
          safeResolve(true);
        } else {
          setTimeout(() => check(retries - 1), 1000);
        }
      };
      check(15);
    });
  }

  async stop(): Promise<void> {
    // 진행 중인 pull 도 함께 종료 (stop() 이 앱 종료 경로의 공통 진입점)
    await this.killPullProcess();
    if (!this.process) return;
    const proc = this.process;
    this.process = null;

    // 프로세스 종료 대기 Promise (최대 5초)
    const waitForExit = new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 5000);
      proc.on('close', () => { clearTimeout(timeout); resolve(); });
    });

    if (process.platform === 'win32' && proc.pid) {
      // Windows: detached 프로세스 트리 전체 종료
      // v0.18.19 patch R32 P3: taskkill 실패(권한 거부, AV 간섭, PID 재사용 race) 시 silent
      // 처리하면 ollama.exe serve 자식 트리가 살아남아 port 11434 squat. 실패 시 fallback
      // SIGKILL + 콘솔 로그로 가시화 (R32 Surface 2 P4).
      //
      // R39 known limitation (의도적 유지): fallback `proc.kill('SIGKILL')` 은 직접 자식(serve)
      // 만 종료하고 detached 손자(ollama runner)는 못 잡는다. 그러나 (1) taskkill `/F /T` 실패
      // 자체가 비현실적이고(정상 경로는 트리 전체 정리), (2) 도달 시 영향은 "다음 실행 시 11434
      // 충돌"이라는 self-DoS 가용성 저하뿐(보안/데이터 영향 0, 다음 healthCheck 가 흡수), (3)
      // fallback 에 트리 종료 재시도를 넣어도 taskkill 이 이미 실패한 상황이라 성공률이 낮다.
      // 변경 효익 < 종료 경로 회귀 위험 → 현 상태(taskkill + SIGKILL + console.warn) 유지.
      try {
        await new Promise<void>((resolve) => {
          // QA18(C-LOW): 타임아웃 필수 — before-quit 이 `await ollamaManager.stop()` 을 무제한
          // 대기하므로, taskkill 이 (AV 간섭/핸들 wedge 로) 반환하지 않으면 app.quit() 에 영영
          // 도달하지 못하고 창 없는 좀비가 남는다(isQuitting 가드 때문에 재시도도 불가).
          // 뒤따르는 waitForExit 5초 캡은 taskkill 이후 단계라 이 구간을 못 덮는다.
          // 이 파일의 다른 모든 execFile 은 이미 타임아웃을 갖는다(--version 5s·서명 30s·인스톨러 300s).
          execFile('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { timeout: 5000 }, (err) => {
            if (err) console.warn(`[Ollama] taskkill failed for pid ${proc.pid}: ${err.message} — fallback SIGKILL`);
            resolve();
          });
        });
      } catch { /* taskkill 실패 시 무시 */ }
      try { proc.kill('SIGKILL'); } catch { /* 이미 종료됨 */ }
    } else {
      try { proc.kill('SIGTERM'); } catch { /* 이미 종료된 프로세스 */ }
    }

    await waitForExit;
  }

  async healthCheck(): Promise<boolean> {
    const url = new URL(this.baseUrl);
    return new Promise((resolve) => {
      const req = http.get({ hostname: url.hostname, port: url.port || 11434, path: '/', timeout: 5000 }, (res) => {
        res.on('error', () => {}); // 응답 drain 중 연결 끊김 시 unhandled error 방지
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    });
  }

  async listModels(): Promise<string[]> {
    const url = new URL(this.baseUrl);
    return new Promise((resolve) => {
      const MAX_RESPONSE = 1024 * 1024; // 1MB
      let resolved = false;
      const safeResolve = (val: string[]) => { if (!resolved) { resolved = true; resolve(val); } };
      const req = http.get({ hostname: url.hostname, port: url.port || 11434, path: '/api/tags', timeout: 5000 }, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > MAX_RESPONSE) { res.destroy(); safeResolve([]); return; }
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            const models = (parsed.models || []).map((m: { name: string }) => m.name);
            safeResolve(models);
          } catch {
            safeResolve([]);
          }
        });
        res.on('error', () => safeResolve([]));
      });
      req.on('error', () => safeResolve([]));
      req.on('timeout', () => { req.destroy(); safeResolve([]); });
    });
  }

  // R44(R43 후속 F3): error(한국어, 구버전 호환 fallback)에 더해 errorKey/errorParams 를
  // 함께 반환 — renderer 가 i18n(mainerr.<key>)으로 현재 UI 언어 메시지를 렌더한다.
  async pullModel(model: string): Promise<{ success: boolean; error?: string; errorKey?: string; errorParams?: Record<string, string> }> {
    const ollamaPath = this.getOllamaPath();
    // 전체 시간 제한(진행 여부와 무관). 기본 모델이 3.3GB → 4.6GB 로 커질 때 30분 → 45분으로 늘렸다 —
    // 30분 그대로면 받을 수 있는 최저 회선 속도가 14.7 → 20.4Mbps 로 올라간다(45분이면 13.6Mbps).
    const PULL_TIMEOUT_MS = 45 * 60 * 1000;

    // 재진입 가드 — 이미 pull 이 진행 중이면 두 번째 요청은 첫 번째 proc 참조를 덮어쓰지
    // 않고 즉시 실패한다. 이전 구현은 this.pullProcess 단일 슬롯에 덮어쓰기만 해서
    // 첫 번째 자식 프로세스가 killPullProcess 에서 보이지 않는 orphan 이 될 수 있었음.
    if (this.pullProcess) {
      return { success: false, error: '다른 모델 다운로드가 이미 진행 중입니다. 완료 후 다시 시도해주세요.', errorKey: 'pullInProgress' };
    }

    return new Promise((resolve) => {
      let settled = false;
      const safeResolve = (result: { success: boolean; error?: string; errorKey?: string; errorParams?: Record<string, string> }) => {
        if (!settled) { settled = true; resolve(result); }
      };

      const proc = spawn(ollamaPath, ['pull', model]);
      // 인스턴스에 등록 — 앱 종료 시 stop() 에서 kill, 고아 프로세스 방지.
      // Windows에서 부모 프로세스가 죽어도 pipe로 연결된 자식은 살아남는 문제(Node + win32)
      // 때문에 명시적 taskkill 이 필요.
      this.pullProcess = proc;
      this.pullCancelRequested = false;
      let lastProgress = '';
      // 실패 사유를 찾을 출력의 끝부분. 사유는 맨 끝에 오므로 끝만 둔다(진행 프레임은 수 MB 까지 쌓인다).
      const OUTPUT_TAIL_CHARS = 4096;
      let outputTail = '';
      const keepTail = (text: string) => { outputTail = (outputTail + text).slice(-OUTPUT_TAIL_CHARS); };

      const timeout = setTimeout(() => {
        // killPullProcess 를 사용해 Windows taskkill /F /T 경로와 통일 — 향후 ollama pull 이
        // 헬퍼 자식을 spawn 하더라도 프로세스 트리 전체가 종료된다.
        this.killPullProcess().catch(() => { /* 이미 죽은 프로세스 무시 */ });
        safeResolve({ success: false, error: '모델 다운로드 타임아웃 (45분). 네트워크를 확인 후 다시 시도해주세요.', errorKey: 'pullTimeout' });
      }, PULL_TIMEOUT_MS);

      // ANSI 제거 · \r\n 혼용 분할 · 퍼센트/상태 매핑은 ./ollama-pull-progress 로 분리 (M5).

      proc.stdout?.on('data', (data: Buffer) => {
        keepTail(data.toString());
        const line = extractLastLine(data.toString());
        if (line && line !== lastProgress) {
          lastProgress = line;
          this.sendProgress({ ...toProgressEvent(line), source: 'pull', model });
        }
      });

      proc.stderr?.on('data', (data: Buffer) => {
        keepTail(data.toString());
        const line = extractLastLine(data.toString());
        if (line && line !== lastProgress) {
          lastProgress = line;
          this.sendProgress({ ...toProgressEvent(line), source: 'pull', model });
        }
      });

      proc.on('error', (err) => {
        clearTimeout(timeout);
        if (this.pullProcess === proc) this.pullProcess = null;
        safeResolve({ success: false, error: `모델 다운로드 실패: ${err.message}`, errorKey: 'pullFailed', errorParams: { detail: err.message } });
      });

      proc.on('close', (code) => {
        clearTimeout(timeout);
        if (this.pullProcess === proc) this.pullProcess = null;
        if (code === 0) {
          safeResolve({ success: true });
        } else if (this.pullCancelRequested) {
          // R44 I-1: 사용자 취소로 죽은 프로세스(비-0 exit / SIGTERM null) — 실패가 아니라
          // 취소로 보고해 renderer 가 빨간 에러 배너를 띄우지 않도록 한다.
          safeResolve({ success: false, error: '모델 다운로드가 취소되었습니다.', errorKey: 'pullCancelled' });
        } else {
          // Ollama 가 적어 준 사유가 있으면 함께 싣는다 — 없을 때의 문구는 종전 그대로.
          const reason = extractPullError(outputTail);
          if (reason) {
            const detail = `${reason} (exit code: ${code})`;
            // QA36: 오래된 Ollama 의 거절은 따로 — 처방이 "Ollama 업데이트" 다(needsNewerOllama 참조).
            const outdated = needsNewerOllama(reason);
            safeResolve({
              success: false,
              error: outdated
                ? `설치된 Ollama 가 오래되어 이 모델을 받을 수 없습니다. Ollama 를 최신 버전으로 업데이트한 뒤 다시 시도해주세요. (${detail})`
                : `모델 다운로드 실패: ${detail}`,
              errorKey: outdated ? 'pullNeedsNewerOllama' : 'pullFailed',
              errorParams: { detail },
            });
          } else {
            safeResolve({ success: false, error: `모델 다운로드 실패 (exit code: ${code})`, errorKey: 'pullFailed', errorParams: { detail: `exit code: ${code}` } });
          }
        }
      });
    });
  }

  /** 진행 중인 `ollama pull` 자식 프로세스를 즉시 종료. 사용자 취소/앱 종료 직전 호출. */
  async killPullProcess(): Promise<void> {
    const proc = this.pullProcess;
    if (!proc) return;
    this.pullCancelRequested = true; // R44 I-1: close 핸들러가 실패 대신 취소로 보고
    this.pullProcess = null;
    if (process.platform === 'win32' && proc.pid) {
      // v0.18.19 patch R32 P3: 위 stop() 과 동일 패턴 — taskkill 실패 시 SIGKILL fallback.
      try {
        await new Promise<void>((resolve) => {
          // QA18(C-LOW): stop() 과 동일 사유로 타임아웃 — killPullProcess 는 stop() 의 첫 줄이라
          // 종료 경로에서 무제한 await 가 된다.
          execFile('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { timeout: 5000 }, (err) => {
            if (err) console.warn(`[Ollama pull] taskkill failed for pid ${proc.pid}: ${err.message} — fallback SIGKILL`);
            resolve();
          });
        });
      } catch { /* 무시 */ }
      try { proc.kill('SIGKILL'); } catch { /* 무시 */ }
    } else {
      try { proc.kill('SIGTERM'); } catch { /* 무시 */ }
    }
  }

  /**
   * renderer에 진행 상태 전송.
   * R44(R43 후속 F3): 완성 문자열 대신 구조화 이벤트(key+params) — renderer 가 렌더 시점
   * UI 언어로 번역해 영어 UI 한국어 메시지/언어 토글 스냅샷 잔존 문제를 해소.
   */
  private sendProgress(event: MainProgressEvent): void {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
      win.webContents.send('setup:progress', event);
    }
  }
}
