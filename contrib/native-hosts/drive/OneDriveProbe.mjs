// One-shot desktop sign-in and metadata probe. It stores no tokens or cursor.
import { openNative } from './broker.mjs';
import { authorizeOneDrive } from './onedrive-auth.mjs';
import { GraphError, OneDriveGraph } from './onedrive.mjs';

const [clientId] = process.argv.slice(2);
try {
  if (process.argv.length !== 3) throw new GraphError('GRAPH_CLIENT_ID_REQUIRED');
  const token = await authorizeOneDrive(clientId, openNative);
  const graph = new OneDriveGraph(() => token);
  const drive = await graph.drive();
  const { observations } = await graph.delta(drive.id);
  console.log(JSON.stringify({
    driveType: drive.type,
    fileObservations: observations.filter(item => item.file && !item.deleted).length,
    folderObservations: observations.filter(item => item.folder && !item.root && !item.deleted).length
  }));
} catch (error) {
  console.error(error instanceof GraphError ? error.code : 'GRAPH_PROBE_FAILED');
  process.exitCode = 1;
}
