import type {
  DeviceConnection,
  InstallRequest,
  JobResult,
  JobState,
  SignOptions
} from '../../shared/types'
import { startJob, releaseJob } from './jobs'
import { signIpa } from './zsign'
import { enableWifiConnections, installPackage, pairDevice } from './backend'
import { backupPairRecordAsync } from './pairing'
import { error as logError } from './log'

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function startSignOperation(options: SignOptions): JobState {
  const job = startJob('sign')
  void (async () => {
    try {
      const result = await signIpa(options, job)
      const jobResult: JobResult = { ...result }

      if (options.installAfterSign && options.installDeviceUdid) {
        try {
          const transport = await installPackage(
            result.outputPath,
            {
              udid: options.installDeviceUdid,
              connection: options.installDeviceConnection ?? 'unknown',
              productVersion: options.installDeviceVersion
            },
            job
          )
          jobResult.installed = { ok: true, transport }
          jobResult.transport = transport
        } catch (installError) {
          const message = messageOf(installError)
          jobResult.installed = { ok: false, transport: '', error: message }
          job.log(`签名成功，但安装失败：${message}`, 'stderr')
        }
      }

      job.finish(job.signal.aborted ? 'canceled' : 'success', { result: jobResult })
    } catch (err) {
      logError('sign operation failed', err)
      job.finish(job.signal.aborted ? 'canceled' : 'failed', { error: messageOf(err) })
    } finally {
      releaseJob(job)
    }
  })()
  return job.snapshot
}

export function startInstallOperation(request: InstallRequest): JobState {
  const job = startJob('install')
  void (async () => {
    try {
      const transport = await installPackage(
        request.ipaPath,
        {
          udid: request.udid,
          connection: request.connection,
          productVersion: request.productVersion
        },
        job
      )
      job.finish(job.signal.aborted ? 'canceled' : 'success', {
        result: { installed: { ok: true, transport }, transport, udid: request.udid }
      })
    } catch (err) {
      logError('install operation failed', err)
      job.finish(job.signal.aborted ? 'canceled' : 'failed', { error: messageOf(err) })
    } finally {
      releaseJob(job)
    }
  })()
  return job.snapshot
}

export function startPairOperation(udid: string, connection?: DeviceConnection): JobState {
  const job = startJob('pair')
  void (async () => {
    try {
      job.stage('pairing')
      await pairDevice(udid, job, connection)
      job.log('配对就绪，正在保存配对文件…', 'system')
      try {
        const record = await backupPairRecordAsync(udid)
        job.log(`配对文件已保存：${record.fileName}`, 'system')
      } catch (backupError) {
        job.log(`配对就绪，但保存配对文件失败：${messageOf(backupError)}`, 'stderr')
      }
      job.finish(job.signal.aborted ? 'canceled' : 'success', { result: { udid } })
    } catch (err) {
      logError('pair operation failed', err, { tail: job.logText.slice(-4000) })
      job.finish(job.signal.aborted ? 'canceled' : 'failed', { error: messageOf(err) })
    } finally {
      releaseJob(job)
    }
  })()
  return job.snapshot
}

export function startWifiOperation(udid: string, connection?: DeviceConnection): JobState {
  const job = startJob('wifi')
  void (async () => {
    try {
      await enableWifiConnections(udid, job, connection)
      job.log('已开启。断开数据线后，设备会通过同一 Wi-Fi 出现在设备列表中。', 'system')
      job.finish(job.signal.aborted ? 'canceled' : 'success', { result: { udid } })
    } catch (err) {
      logError('wifi operation failed', err, { tail: job.logText.slice(-4000) })
      job.finish(job.signal.aborted ? 'canceled' : 'failed', { error: messageOf(err) })
    } finally {
      releaseJob(job)
    }
  })()
  return job.snapshot
}
