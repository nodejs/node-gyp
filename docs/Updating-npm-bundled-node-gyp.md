# Updating the npm-bundled version of node-gyp

**Note: The Unix instructions below are tested and known to work with npm 8 and older. The Windows instructions for npm 7 and later are based on a working setup with npm 10.8.2.**

**Note: These instructions will be undone if you reinstall or upgrade npm or node! For a more permanent (and simpler) solution, see [Force-npm-to-use-global-node-gyp.md](Force-npm-to-use-global-node-gyp.md). (npm 6 or older only!)**

[Many issues](https://github.com/nodejs/node-gyp/issues?q=label%3A"ERR!+node-gyp+-v+<%3D+v9.x.x") are opened by users who are
not running a [current version of node-gyp](https://github.com/nodejs/node-gyp/releases).

`npm` bundles its own, internal, copy of `node-gyp`. This internal copy is independent of any globally installed copy of node-gyp that
may have been installed via `npm install -g node-gyp`.

This means that while `node-gyp` doesn't get installed into your `$PATH` by default, npm still keeps its own copy to invoke when you
attempt to `npm install` a native add-on.

Sometimes, you may need to update npm's internal node-gyp to a newer version than what is installed. A simple `npm install -g node-gyp`
_won't_ do the trick since npm will continue to use its internal copy over the global one.

So instead:

## Version of npm

We need to start by knowing your version of `npm`:
```bash
npm --version
```

## Linux, macOS, Solaris, etc.

Unix is easy. Just run the following command.

If your npm is version ___7 or higher___, do:
```bash
$ npm explore npm/node_modules/@npmcli/run-script -g -- npm_config_global=false npm install node-gyp@latest
```

Else if your npm is version ___less than 7___, do:
```bash
$ npm explore npm/node_modules/npm-lifecycle -g -- npm install node-gyp@latest
```

If the command fails with a permissions error, please try `sudo` and then the command.

## Windows

For npm 7 and later, run the following commands in **PowerShell started with "Run as Administrator"** if Node.js is installed under a protected directory such as "Program Files":

```powershell
$nodePath = Split-Path -Parent (Get-Command node).Path
npm install --global --prefix "$nodePath\node_modules\npm" node-gyp@latest
```

The prefix points to npm's installation directory next to `node.exe`, so npm updates the copy of `node-gyp` that it uses internally.

For npm versions older than 7, use the legacy instructions below in a `cmd.exe` started with "Run as Administrator" if Node.js is installed under a protected directory.

First, find the location of `node.exe` if you do not already know it:

```cmd
where node
```

Then change to the directory containing `node.exe`, for example:

```cmd
cd "C:\Program Files\nodejs"
```

Change to npm's lifecycle directory:

```cmd
cd node_modules\npm\node_modules\npm-lifecycle
```

Finish by running:

```cmd
npm install node-gyp@latest
```
