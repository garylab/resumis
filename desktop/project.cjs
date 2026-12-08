const fs = require('node:fs/promises');
const path = require('node:path');

async function optional(file) {
  try { return await fs.readFile(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function readProject(directory) {
  const [content, style, photo, metadata] = await Promise.all([
    fs.readFile(path.join(directory, 'resume.md'), 'utf8'),
    fs.readFile(path.join(directory, 'style.css'), 'utf8'),
    optional(path.join(directory, 'photo.jpg')), optional(path.join(directory, 'resumis.json')),
  ]);
  return { content, style, name: metadata ? JSON.parse(metadata).name : path.basename(directory),
    photo: photo ? 'data:image/jpeg;base64,' + photo.toString('base64') : '' };
}

async function writeProject(directory, project) {
  const staging = await fs.mkdtemp(path.join(directory, '.resumis-'));
  const files = new Map([['resume.md', project.content], ['style.css', project.style],
    ['resumis.json', JSON.stringify({ name: project.name })], ['photo.jpg', project.photo ? Buffer.from(project.photo.split(',')[1], 'base64') : null]]);
  const backups = [], installed = [];
  try {
    for (const [file, data] of files) {
      if (data !== null) await fs.writeFile(path.join(staging, file), data);
    }
    for (const [file, data] of files) {
      const dest = path.join(directory, file);
      try {
        const stat = await fs.lstat(dest);
        if (!stat.isFile()) throw new Error('Expected a regular file: ' + file);
        await fs.rename(dest, path.join(staging, file + '.bak'));
        backups.push(file);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (data !== null) {
        await fs.rename(path.join(staging, file), dest);
        installed.push(file);
      }
    }
  } catch (error) {
    for (const file of installed) await fs.unlink(path.join(directory, file));
    for (const file of backups) await fs.rename(path.join(staging, file + '.bak'), path.join(directory, file));
    await fs.rm(staging, { recursive: true });
    throw error;
  }
  await fs.rm(staging, { recursive: true });
}
module.exports = { readProject, writeProject };
