#!/usr/bin/env node
import { addModules } from './install.mjs';
import { createProject, generate } from './scaffold.mjs';
import { compileViews } from './compiler.mjs';
import { loadProjectConfig, resolveWorkspaceRoot } from './project-config.mjs';
import { checkApplicationProject, checkWorkspace } from './project-check.mjs';
import { readFile, readdir, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const [command, ...args] = process.argv.slice(2);
const help =
  'jingchuanchu create <directory> [--preset core|singleplayer] [--style css|less] [--bundle <release-directory>] [--profile application|legacy-v0.4]\njingchuanchu generate view|scene|component|page|store|theme <kebab-name> [--project <directory>] [--parent <registration-file>] [--page <name>|--shared] [--route <path>] [--domain <name>] [--extends <theme>] [--style css|less]\njingchuanchu add --modules assets,input|--all --bundle <directory> [--project <directory>]\njingchuanchu check [--workspace] [directory]';
async function compileViewsInDirectory(directory, checked) {
  if (checked.has(directory)) return;
  checked.add(directory);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && (entry.name === 'node_modules' || entry.name === 'dist')) continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) await compileViewsInDirectory(file, checked);
    else if (file.endsWith('.ts')) await compileViews(await readFile(file, 'utf8'), file);
  }
}
async function compileProjectViews(configuration, checked) {
  for (const path of ['src', ...Object.values(configuration.paths)]) {
    const directory = resolve(configuration.root, path);
    try {
      await access(directory);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    await compileViewsInDirectory(directory, checked);
  }
}
try {
  if (!command || command === '--help') {
    console.log(help);
  } else if (command === 'check') {
    let workspaceMode = false;
    const positional = [];
    for (const arg of args) {
      if (arg === '--workspace') workspaceMode = true;
      else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
      else positional.push(arg);
    }
    if (positional.length > 1) throw new Error(help);
    const configuration = await loadProjectConfig(resolve(positional[0] ?? '.'));
    if (workspaceMode || configuration.profile === 'workspace') {
      const diagnostics = await checkWorkspace(configuration);
      if (diagnostics.length) throw new Error(diagnostics.join('\n'));
      const workspaceConfig = await resolveWorkspaceRoot(configuration);
      const checked = new Set();
      for (const relDir of Object.values(workspaceConfig.workspace.shared)) {
        const directory = resolve(workspaceConfig.root, relDir);
        try {
          await access(directory);
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          throw error;
        }
        await compileViewsInDirectory(directory, checked);
      }
      for (const appRel of workspaceConfig.workspace.applications) {
        const appConfig = await loadProjectConfig(resolve(workspaceConfig.root, appRel));
        await compileProjectViews(appConfig, checked);
      }
      console.log('workspace: applications, shared boundaries, and engine single-instance passed');
    } else {
      if (configuration.profile === 'application') {
        const diagnostics = await checkApplicationProject(configuration);
        if (diagnostics.length) throw new Error(diagnostics.join('\n'));
      }
      const checked = new Set();
      await compileProjectViews(configuration, checked);
      console.log(`${configuration.profile}: component resources and bindings passed`);
    }
  } else {
    const positional = [],
      options = {};
    for (let i = 0; i < args.length; i++) {
      if (!args[i].startsWith('--')) {
        positional.push(args[i]);
        continue;
      }
      const key = args[i].slice(2);
      const allowed =
        command === 'create'
          ? ['preset', 'style', 'bundle', 'profile']
          : command === 'add'
            ? ['project', 'modules', 'all', 'bundle']
            : ['project', 'parent', 'style', 'page', 'shared', 'route', 'domain', 'extends'];
      if (!allowed.includes(key)) throw new Error(`Unknown option ${args[i]}`);
      if (key === 'shared' || key === 'all') {
        options[key] = true;
        continue;
      }
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
      options[key] = value;
    }
    if (command === 'create' && positional.length === 1)
      console.log(
        `Created ${await createProject(positional[0], options)}\nNext: npm install, npm run check, npm run build`,
      );
    else if (command === 'generate' && positional.length === 2)
      console.log((await generate(positional[0], positional[1], options)).join('\n'));
    else if (command === 'add' && positional.length === 0) {
      const result = await addModules(options);
      console.log(
        `Added ${result.modules.join(', ')}\nNext: ${result.next} (updates the lockfile; not run automatically)`,
      );
    } else throw new Error(help);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
