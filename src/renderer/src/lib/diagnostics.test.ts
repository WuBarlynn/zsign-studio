import { describe, expect, it } from 'vitest'
import { buildDiagnostics, redactDiagnostics } from './diagnostics'
import type { AppMeta, EnvStatus, IosDevice, JobLogLine, JobState } from '@shared/types'

const meta: AppMeta = {
  version: '1.1.11',
  platform: 'darwin',
  arch: 'arm64',
  isPackaged: false
}

describe('diagnostics redaction', () => {
  it('shortens full device identifiers in both formats', () => {
    const text =
      'legacy 00008150001A78502E28C01C0011223344556677 modern 00008150-001A78502E28C01C'
    const redacted = redactDiagnostics(text)
    expect(redacted).not.toContain('00008150001A78502E28C01C0011223344556677')
    expect(redacted).not.toContain('00008150-001A78502E28C01C')
    expect(redacted).toContain('00008150…C01C')
  })

  it('removes passwords and private keys', () => {
    const text = [
      '$ zsign -p hunter2 --password=secret app.ipa',
      'password: topsecret',
      '{"password": "jsonsecret"}',
      'p12Password=another',
      '-----BEGIN PRIVATE KEY-----',
      'MIIBOgIBAAJBAK...',
      '-----END PRIVATE KEY-----'
    ].join('\n')
    const redacted = redactDiagnostics(text)
    expect(redacted).not.toContain('hunter2')
    expect(redacted).not.toContain('secret')
    expect(redacted).not.toContain('topsecret')
    expect(redacted).not.toContain('jsonsecret')
    expect(redacted).not.toContain('another')
    expect(redacted).not.toContain('MIIBOgIBAAJBAK')
    expect(redacted).toContain('[已移除私钥内容]')
  })

  it('replaces personal home directories and keeps normal text', () => {
    const text = '/Users/alice/Library/Application Support/ZSign Studio\n安装成功'
    const redacted = redactDiagnostics(text)
    expect(redacted).not.toContain('alice')
    expect(redacted).toContain('~/Library')
    expect(redacted).toContain('安装成功')
  })
})

describe('diagnostics report', () => {
  it('includes counts, attempt summaries and redacted logs', () => {
    const devices: IosDevice[] = [
      {
        udid: '00008110-001A2D3E4F5A6B7C',
        name: 'Alice iPhone',
        deviceClass: 'iPhone',
        productType: 'iPhone16,1',
        productVersion: '18.4',
        buildVersion: '22E240',
        connection: 'USB',
        modelName: 'iPhone 15 Pro',
        channels: ['USB', 'Network'],
        sources: ['usbmux', 'bonjour'],
        lastSeenAt: 1,
        provisional: false
      }
    ]
    const env: EnvStatus = {
      platform: 'darwin',
      arch: 'arm64',
      dataDir: '/Users/alice/Library/Application Support/ZSign Studio',
      pairingHome: '/Users/alice/Library/Application Support/ZSign Studio/pairing',
      items: [{ key: 'zsign', label: 'zsign 签名引擎', ok: true, detail: 'v1.1.3' }]
    }
    const job: JobState = {
      jobId: 'job-1',
      kind: 'sign',
      status: 'success',
      stage: 'done',
      startedAt: 1,
      result: {
        installed: {
          ok: false,
          transport: '',
          error: '安装失败：密码 hunter2 被拒绝',
          attempts: [
            { label: 'USB 安装', ok: false, kind: 'authorization', summary: 'denied', elapsedMs: 10 },
            { label: 'USB 流式安装', ok: true, elapsedMs: 20 }
          ]
        }
      },
      seq: 1
    }
    const logs: JobLogLine[] = [
      {
        jobId: 'job-1',
        line: 'device 00008110-001A2D3E4F5A6B7C connected',
        stream: 'system'
      }
    ]
    const report = buildDiagnostics({
      meta,
      env,
      settings: {
        theme: 'light',
        outputDir: '/Users/alice/Desktop/out',
        autoInstallAfterSign: true,
        openOutputAfterSign: false
      },
      devices,
      pairing: [],
      job,
      logs,
      generatedAt: new Date('2026-12-15T00:00:00Z')
    })
    expect(report).toContain('设备: 1 台')
    expect(report).toContain('USB+Network')
    expect(report).toContain('通道 USB 安装: 失败')
    expect(report).toContain('通道 USB 流式安装: 成功')
    expect(report).toContain('~/Library')
    expect(report).not.toContain('alice')
    expect(report).not.toContain('00008110-001A2D3E4F5A6B7C')
    expect(report).not.toContain('hunter2')
    expect(report).not.toContain('Alice iPhone')
  })
})
