'use strict'

const { describe, it, before, after } = require('mocha')
const assert = require('assert')
const path = require('path')
const os = require('os')
const gyp = require('../lib/node-gyp')
const requireInject = require('require-inject')
const semver = require('semver')
const install = require('../lib/install')

const versionSemver = semver.parse(process.version)

const configure = requireInject('../lib/configure', {
  'graceful-fs': {
    openSync: () => 0,
    closeSync: () => {},
    existsSync: () => true,
    readFileSync: () => '#define NODE_MAJOR_VERSION ' + versionSemver.major + '\n' +
        '#define NODE_MINOR_VERSION ' + versionSemver.minor + '\n' +
        '#define NODE_PATCH_VERSION ' + versionSemver.patch + '\n',
    promises: {
      stat: async () => ({}),
      mkdir: async () => {},
      writeFile: async () => {}
    }
  }
})

const configure2 = requireInject('../lib/configure', {
  'graceful-fs': {
    openSync: () => 0,
    closeSync: () => {},
    existsSync: () => true,
    readFileSync: () => '#define NODE_MAJOR_VERSION 8\n' +
        '#define NODE_MINOR_VERSION 0\n' +
        '#define NODE_PATCH_VERSION 0\n',
    promises: {
      stat: async () => ({}),
      mkdir: async () => {},
      writeFile: async () => {}
    }
  }
})

const SPAWN_RESULT = cb => ({ on: function () { cb() } })

const driveLetter = os.platform() === 'win32' ? `${process.cwd().split(path.sep)[0]}` : ''
function checkTargetPath (target, value) {
  let targetPath = path.join(path.sep, target, 'include',
    'node', 'common.gypi')
  if (process.platform === 'win32') {
    targetPath = driveLetter + targetPath
  }

  return targetPath.localeCompare(value) === 0
}

describe('configure-nodedir', function () {
  // CI harnesses such as citgm export npm_config_nodedir, which parseArgv lets
  // override --nodedir, so keep it out of these tests
  const envKeys = ['npm_config_nodedir', 'npm_package_config_node_gyp_nodedir']
  const savedEnv = {}

  before(function () {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
  })

  after(function () {
    for (const key of envKeys) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key]
      }
    }
  })

  it('configure nodedir with node-gyp command line', function (done) {
    const prog = gyp()
    prog.parseArgv(['dummy_prog', 'dummy_script', '--nodedir=' + path.sep + 'usr'])

    prog.spawn = function (program, args) {
      for (let i = 0; i < args.length; i++) {
        if (checkTargetPath('usr', args[i])) {
          return SPAWN_RESULT(done)
        }
      };
      assert.fail()
    }
    configure(prog, []).catch(done)
  })

  if (process.config.variables.use_prefix_to_find_headers) {
    it('use-prefix-to-find-headers build time option - match', function (done) {
      const prog = gyp()
      prog.parseArgv(['dummy_prog', 'dummy_script'])

      prog.spawn = function (program, args) {
        for (let i = 0; i < args.length; i++) {
          const nodedir = process.config.variables.node_prefix
          if (checkTargetPath(nodedir, args[i])) {
            return SPAWN_RESULT(done)
          }
        };
        assert.fail()
      }
      configure(prog, []).catch(done)
    })

    it('use-prefix-to-find-headers build time option - no match', function (done) {
      const prog = gyp()
      prog.parseArgv(['dummy_prog', 'dummy_script'])

      prog.spawn = function (program, args) {
        for (let i = 0; i < args.length; i++) {
          const nodedir = process.config.variables.node_prefix
          if (checkTargetPath(nodedir, args[i])) {
            assert.fail()
          }
        };
        return SPAWN_RESULT(done)
      }
      configure2(prog, []).catch(done)
    })

    it('use-prefix-to-find-headers build time option, target specified', function (done) {
      const prog = gyp()
      prog.parseArgv(['dummy_prog', 'dummy_script', '--target=8.0.0'])

      prog.spawn = function (program, args) {
        for (let i = 0; i < args.length; i++) {
          const nodedir = process.config.variables.node_prefix
          if (checkTargetPath(nodedir, args[i])) {
            assert.fail()
          }
        };
        return SPAWN_RESULT(done)
      }
      configure(prog, []).catch(done)
    })
  }
})

describe('configure with an installed prerelease Node', function () {
  const prefix = path.resolve('test-node-prefix')
  const versionHeader = path.join(prefix, 'include', 'node', 'node_version.h')
  const version = Object.getOwnPropertyDescriptor(process, 'version')
  const execPath = Object.getOwnPropertyDescriptor(process, 'execPath')
  const installedHeader = [
    '#define NODE_MAJOR_VERSION 28',
    '#define NODE_MINOR_VERSION 0',
    '#define NODE_PATCH_VERSION 0',
    '#define NODE_VERSION_IS_RELEASE 0'
  ].join('\n')

  async function configurePrerelease (opts, readFileSync, execPathValue = path.join(prefix, 'bin', 'node')) {
    const configure = requireInject('../lib/configure', {
      '../lib/find-python': { findPython: async () => 'python' },
      '../lib/create-config-gypi': {
        createConfigGypi: async ({ buildDir }) => path.join(buildDir, 'config.gypi')
      },
      'graceful-fs': {
        readFileSync,
        promises: {
          stat: async () => ({}),
          mkdir: async () => {}
        }
      }
    })
    const prog = gyp()
    prog.opts = opts
    prog.commands.install = args => install(prog, args)
    let spawnArgs
    prog.spawn = (program, args) => {
      spawnArgs = args
      return { on: (event, onExit) => onExit(0) }
    }

    Object.defineProperty(process, 'version', { value: 'v28.0.0-pre' })
    Object.defineProperty(process, 'execPath', { value: execPathValue })
    try {
      await configure(prog, ['-f', 'make'])
      return spawnArgs
    } finally {
      Object.defineProperty(process, 'version', version)
      Object.defineProperty(process, 'execPath', execPath)
    }
  }

  it('uses matching headers beside the running prerelease executable', async function () {
    const args = await configurePrerelease({}, filename => {
      assert.strictEqual(filename, versionHeader)
      return installedHeader
    })
    assert.ok(args.includes('-Dnode_root_dir=' + prefix))
  })

  it('preserves the install error when local headers are missing', async function () {
    await assert.rejects(configurePrerelease({}, () => {
      throw Object.assign(new Error('missing header'), { code: 'ENOENT' })
    }), /"pre" versions of node cannot be installed/)
  })

  it('rejects headers for the final release of the same version', async function () {
    const releaseHeader = installedHeader.replace('NODE_VERSION_IS_RELEASE 0', 'NODE_VERSION_IS_RELEASE 1')
    await assert.rejects(configurePrerelease({}, () => releaseHeader),
      /"pre" versions of node cannot be installed/)
  })

  it('uses matching headers beside a Windows prefix node.exe', async function () {
    const args = await configurePrerelease({}, filename => {
      assert.strictEqual(filename, versionHeader)
      return installedHeader
    }, path.join(prefix, 'node.exe'))
    assert.ok(args.includes('-Dnode_root_dir=' + prefix))
  })

  it('rejects prerelease headers with a mismatched numeric version', async function () {
    const mismatchedHeader = installedHeader.replace('NODE_MINOR_VERSION 0', 'NODE_MINOR_VERSION 1')
    await assert.rejects(configurePrerelease({}, () => mismatchedHeader),
      /"pre" versions of node cannot be installed/)
  })

  it('does not use host headers for a different prerelease target', async function () {
    await assert.rejects(configurePrerelease({ target: '28.1.0-pre' }, () => installedHeader),
      /"pre" versions of node cannot be installed/)
  })
})
