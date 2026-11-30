// One-shot desktop sign-in and protocol probe. It stores no tokens or cursor.
import { randomUUID } from 'node:crypto';
import { openNative } from './broker.mjs';
import { authorizeOneDrive } from './onedrive-auth.mjs';
import { GraphError, OneDriveGraph } from './onedrive.mjs';

const [clientId, option] = process.argv.slice(2);
const write = option === '--create-test-copy';
let testFile;
try {
  if (!clientId || (option !== undefined && !write) || process.argv.length > 4)
    throw new GraphError('GRAPH_CLIENT_ID_REQUIRED');
  const token = await authorizeOneDrive(clientId, openNative, { write });
  const graph = new OneDriveGraph(() => token);
  const drive = await graph.drive();
  if (write) {
    const root = await graph.root(drive.id);
    testFile = 'Writ-test-' + randomUUID() + '.txt';
    const result = await graph.saveNewFile(drive.id, root, testFile, Buffer.from('Writ OneDrive connection test.\n'));
    console.log(JSON.stringify({ driveType: drive.type, testFile, bytes: result.size, sha256: result.sha256 }));
  } else {
    const { observations } = await graph.delta(drive.id);
    console.log(JSON.stringify({
      driveType: drive.type,
      fileObservations: observations.filter(item => item.file && !item.deleted).length,
      folderObservations: observations.filter(item => item.folder && !item.root && !item.deleted).length
    }));
  }
} catch (error) {
  const code = error instanceof GraphError ? error.code : 'GRAPH_PROBE_FAILED';
  console.error(testFile ? JSON.stringify({ error: code, testFile }) : code);
  process.exitCode = 1;
}
