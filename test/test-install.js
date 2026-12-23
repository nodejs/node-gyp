'use strict'

const { describe, it, afterEach, beforeEach } = require('mocha')
const { rm, mkdir, mkdtemp, readFile, writeFile } = require('fs/promises')
const { createWriteStream } = require('fs')
const assert = require('assert')
const crypto = require('crypto')
const http = require('http')
const path = require('path')
const os = require('os')
const zlib = require('zlib')
const tar = require('tar')
const { pipeline: streamPipeline } = require('stream/promises')
const requireInject = require('require-inject')
const { FULL_TEST, platformTimeout } = require('./common')
const gyp = require('../lib/node-gyp')
const install = require('../lib/install')
const { download } = require('../lib/download')

describe('install', function () {
  // stat always throws EACCES, so a test that reaches fs.stat fails unless it
  // expects that. The -pre guard returns before stat.
  function installWithStat (opts) {
    let statCalled = 0
    const mockInstall = requireInject('../lib/install', {
      'graceful-fs': {
        promises: {
          stat (_) {
            const err = new Error()
            err.code = 'EACCES'
            statCalled++
            throw err
          }
        }
      }
    })
    const Gyp = {
      devDir: __dirname,
      opts,
      commands: {
        install: (...args) => mockInstall(Gyp, ...args),
        remove: async () => {}
      }
    }
    return {
      Gyp,
      statCalled: () => statCalled
    }
  }

  it('EACCES retry once', async () => {
    // A release version, so a -pre process.version still reaches fs.stat.
    // eaccesFallback prepends --node_gyp_internal_noretry and processRelease
    // only treats argv[0] as a version, so the version has to stay on
    // opts.target to survive the retry.
    const { Gyp, statCalled } = installWithStat({
      ensure: true,
      target: '26.0.0'
    })

    let err
    try {
      await Gyp.commands.install([])
    } catch (e) {
      err = e
    }

    assert.ok(err)
    assert.strictEqual(err.code, 'EACCES')
    assert.strictEqual(statCalled(), 2)
  })

  it('pre version without nodedir throws before stat', async () => {
    const { Gyp, statCalled } = installWithStat({
      ensure: true,
      target: '26.15.2-pre'
    })

    await assert.rejects(
      Gyp.commands.install([]),
      /"pre" versions of node cannot be installed/
    )
    assert.strictEqual(statCalled(), 0)
  })

  it('pre version with nodedir skips install', async () => {
    const { Gyp, statCalled } = installWithStat({
      ensure: true,
      target: '26.15.2-pre',
      nodedir: __dirname
    })

    await Gyp.commands.install([])
    assert.strictEqual(statCalled(), 0)
  })

  it('download a tarball whose last bytes arrive late', async function () {
    const version = '26.0.0'
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'node-gyp-test-'))
    const headerDir = path.join(tmpDir, `node-v${version}`, 'include', 'node')
    await mkdir(headerDir, { recursive: true })
    // a small archive is not enough: tar must reach the end of the archive before the download ends
    const header = '// node.h\n'.repeat(100000)
    await writeFile(path.join(headerDir, 'node.h'), header)
    await tar.create({ file: path.join(tmpDir, 'headers.tar'), cwd: tmpDir }, [`node-v${version}`])

    const tarball = zlib.gzipSync(await readFile(path.join(tmpDir, 'headers.tar')))
    const nodeLib = Buffer.from('node.lib')
    const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')
    const shasums = [
      `${sha256(tarball)}  node-v${version}-headers.tar.gz`,
      ...['win-arm64', 'win-x64', 'win-x86'].map((dir) => `${sha256(nodeLib)}  ${dir}/node.lib`)
    ].join('\n')

    const server = http.createServer((req, res) => {
      if (req.url.endsWith('.tar.gz')) {
        // hold back the gzip trailer, like a slow connection
        res.writeHead(200, { 'content-length': tarball.length })
        res.write(tarball.subarray(0, -8))
        setTimeout(() => res.end(tarball.subarray(-8)), 200)
      } else if (req.url.endsWith('.lib')) {
        res.end(nodeLib)
      } else {
        res.end(shasums)
      }
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

    try {
      const prog = gyp()
      prog.parseArgv([])
      prog.devDir = path.join(tmpDir, 'devDir')
      prog.opts.target = version
      prog.opts['dist-url'] = `http://127.0.0.1:${server.address().port}`

      await install(prog, [])

      const installed = await readFile(path.join(prog.devDir, version, 'include', 'node', 'node.h'), 'utf8')
      assert.strictEqual(installed, header)
    } finally {
      await new Promise((resolve) => server.close(resolve))
      await rm(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 })
    }
  })

  it('EACCES retry keeps the requested version', async () => {
    const argvs = []
    const mockInstall = requireInject('../lib/install', {
      'graceful-fs': {
        promises: {
          stat (_) {
            const err = new Error()
            err.code = 'EACCES'
            throw err
          }
        }
      }
    })
    const Gyp = {
      devDir: __dirname,
      opts: {
        ensure: true
      },
      commands: {
        install: (...args) => {
          argvs.push(args[0])
          return mockInstall(Gyp, ...args)
        },
        remove: async () => {}
      }
    }

    try {
      await Gyp.commands.install(['99.0.0'])
    } catch (e) {
      // the install itself cannot succeed here, only the argv it retries with matters
    }

    assert.equal(argvs.length, 2)
    assert.equal(argvs[1][0], '99.0.0')
  })

  describe('parallel', function () {
    let prog

    beforeEach(async () => {
      prog = gyp()
      prog.parseArgv([])
      prog.devDir = await mkdtemp(path.join(os.tmpdir(), 'node-gyp-test-'))
    })

    afterEach(async () => {
      await rm(prog.devDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 })
      prog = null
    })

    const runIt = (name, fn) => {
      // only run these tests if we are running a version of Node with predictable version path behavior
      if (!FULL_TEST) {
        return it.skip('Skipping parallel installs test due to test environment configuration')
      }

      return it(name, async function () {
        this.timeout(platformTimeout(4, { win32: 20 }))
        await fn.call(this)
        const expectedDir = path.join(prog.devDir, process.version.replace(/^v/, ''))
        await rm(expectedDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 })
        await Promise.all(new Array(5).fill(0).map(async (_, i) => {
          const title = `${' '.repeat(8)}${name} ${(i + 1).toString().padEnd(2, ' ')}`
          console.log(`${title} : Start`)
          console.time(title)
          await install(prog, [])
          console.timeEnd(title)
        }))
      })
    }

    runIt('ensure=true', async function () {
      prog.opts.ensure = true
    })

    runIt('ensure=false', async function () {
      prog.opts.ensure = false
    })

    runIt('tarball', async function () {
      prog.opts.tarball = path.join(prog.devDir, 'node-headers.tar.gz')
      const dl = await download(prog, `https://nodejs.org/dist/${process.version}/node-${process.version}.tar.gz`)
      await streamPipeline(dl.body, createWriteStream(prog.opts.tarball))
    })
  })
})
