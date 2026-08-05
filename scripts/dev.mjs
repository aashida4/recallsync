import { spawn } from 'node:child_process'
import process from 'node:process'

const vite = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['exec', 'vite', '--', '--host', '127.0.0.1'], {
  stdio: 'inherit',
  env: process.env,
})

let electron
let stopped = false

async function waitForServer(url, attempts = 80) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      // Vite is still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('Vite development server did not start')
}

function stop(exitCode = 0) {
  if (stopped) return
  stopped = true
  electron?.kill()
  vite.kill()
  process.exit(exitCode)
}

vite.on('exit', code => {
  if (!stopped && code !== 0) stop(code ?? 1)
})

try {
  const devUrl = 'http://127.0.0.1:5173'
  await waitForServer(devUrl)
  electron = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['exec', 'electron', '.'], {
    stdio: 'inherit',
    env: { ...process.env, RECALLSYNC_DEV_URL: devUrl },
  })
  electron.on('exit', code => stop(code ?? 0))
} catch (error) {
  console.error(error)
  stop(1)
}

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
