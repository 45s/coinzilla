import { spawn } from 'node:child_process'
import { createAppProcessSupervisor } from './lib/process/create-app-process-supervisor.js'
import { resolveAppProcessCommand } from './lib/process/resolve-app-process-command.js'

const commands = {
  server: ['--filter', '@coinzilla/harvester', 'dev'],
  client: ['--filter', '@coinzilla/system-ui', 'start'],
  'system-ui': ['--filter', '@coinzilla/system-ui', 'start'],
  'server:prod': ['--filter', '@coinzilla/harvester', 'start'],
  'client:prod': ['--filter', '@coinzilla/system-ui', 'build'],
  'system-ui:prod': ['--filter', '@coinzilla/system-ui', 'build'],
}

const [, , requested] = process.argv
let selected

if (requested === 'app') {
  selected = ['server', 'system-ui']
} else if (requested === 'app:prod') {
  selected = ['server:prod', 'system-ui:prod']
} else {
  selected = [requested]
}

if (!selected.every((name) => Object.hasOwn(commands, name))) {
  process.stderr.write('Usage: pnpm run server | system-ui (client alias) | app | app:prod\n')
  process.exit(1)
}

const children = new Map()
const supervisor = createAppProcessSupervisor({
  children,
  onDiagnostic: (record) => {
    try {
      const diagnostic = {
        timestamp: new Date().toISOString(),
        level: 'debug',
        ...record,
      }
      process.stderr.write(`${JSON.stringify(diagnostic)}\n`)
    } catch {
      // Root launcher diagnostics must not affect child supervision.
    }
  },
})

for (const name of selected) {
  let launchCommand
  try {
    launchCommand = resolveAppProcessCommand({
      platform: process.platform,
      nodeExecutable: process.execPath,
      packageManagerPath: process.env.npm_execpath,
      packageManagerArguments: commands[name],
    })
  } catch (error) {
    process.stderr.write(`Unable to resolve ${name} launch command: ${error.message}\n`)
    process.exitCode = 1
    break
  }
  const child = spawn(launchCommand.command, launchCommand.args, {
    stdio: 'inherit',
    shell: launchCommand.shell,
  })

  children.set(name, child)
  child.on('error', (error) => {
    supervisor.stopChildren({ exitCode: 1 })
    try {
      process.stderr.write(`Unable to start ${name}: ${error.message}\n`)
    } catch {
      // A failed error-reporting stream must not prevent sibling cleanup.
    }
  })
  child.on('exit', (...exitArguments) => {
    const [code, signal] = exitArguments
    children.delete(name)
    supervisor.handleChildExit({
      childName: name,
      code,
      signal,
      stopOnSuccessfulExit: selected.length > 1 && name !== 'system-ui:prod',
    })
  })
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => supervisor.handleSignal(signal))
}
