// Explicitly malformed LINUXSUP1 test peer for supervisor-owner-test.c only:
// loaded by runtime/supervisor-policy.mjs in place of the generated owner. It
// holds no policy. Its reply to a CONTROL frame depends on the role field:
//   role 1: SERVED (an outcome that does not belong to CONTROL)
//   role 2: REVOKE_REFUSED carrying S1 (a control reply with an effect)
//   role 3: ERROR (the interpreter's own failure)
//   roles 4 and 5: CONTROL outcomes with inconsistent containment flags
//   role 6: clean CHANNEL_DENIED, to advance the sequence before a DRAIN
// to DRAIN: REVOKE_APPLIED, or a finish/incomplete reply carrying S1 after
// one/two clean control replies; to PROVISION: PROVISIONED, with an effect
// for the group-writable fixture or containment for the linked fixture;
// to SESSION_LOST: SERVED without its required containment;
// to WORKER: an inconsistent containment flag, a slow well-formed reply
// for worker 3, a changed input generation for worker 4 after a clock
// advance, or another worker's receipt for worker 5;
// and to ROLE: SERVED for index 7, ROLE_ADMITTED carrying
// S1 for index 8, ROLE_ADMITTED requiring containment for index 9, otherwise
// ROLE_ADMITTED, so the test's role processes start and the malformed replies
// above are reached.
const replies = {
  '1': 'SERVED\t0\t-',
  '2': 'REVOKE_REFUSED\t0\tS1',
  '3': 'ERROR\t1\t-',
  '4': 'REVOKE_REFUSED\t1\t-',
  '5': 'REVOKE_APPLIED\t0\t-',
  '6': 'CHANNEL_DENIED\t0\t-',
};
const drains = { 4: 'DRAIN_COMPLETE\t1\tS1', 5: 'DRAIN_INCOMPLETE\t1\tS1' };
const roles = { '7': 'SERVED\t0\t-', '8': 'ROLE_ADMITTED\t0\tS1', '9': 'ROLE_ADMITTED\t1\t-' };
function provisionReply(mode, links) {
  if (Number(mode) === 0o100620) return 'PROVISIONED\t0\tS1';
  if (links === '2') return 'PROVISIONED\t1\t-';
  return 'PROVISIONED\t0\t-';
}

function workerReply(worker, now) {
  if (worker === '3') {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12000);
    return 'WORKER_ADMITTED\t0\tA3:1:60:1:1:1';
  }
  if (worker === '4') return `WORKER_ADMITTED\t0\tA4:1:60:1:1:${now === '111' ? '1' : '2'}`;
  if (worker === '5') return 'WORKER_ADMITTED\t0\tA1:1:60:1:1:1';
  return 'WORKER_ADMITTED\t1\tA1:1:60:1:1:1';
}

export default {
  initial: () => 0,
  dispatch: (sequence, frame) => {
    const field = frame.split('\t');
    const body = field[1] === 'PROVISION' ? provisionReply(field[2], field[3])
      : field[1] === 'DRAIN' ? (drains[sequence] ?? 'REVOKE_APPLIED\t1\t-')
      : field[1] === 'SESSION_LOST' ? 'SERVED\t0\t-'
      : field[1] === 'WORKER' ? workerReply(field[2], field[5])
      : field[1] === 'ROLE' ? (roles[field[2]] ?? 'ROLE_ADMITTED\t0\t-')
      : (replies[field[3]] ?? 'ERROR\t1\t-');
    return [sequence + 1, `LINUXSUP1\t${sequence + 1}\t${body}\n`];
  },
  next: step => step[0],
  reply: step => step[1],
};
