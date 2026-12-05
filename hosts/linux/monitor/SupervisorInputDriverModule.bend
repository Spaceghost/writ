import Base
import ./SupervisorWire.bend as SW
import ./SupervisorWireTests.bend as WT
import ./SupervisorOwnerTests.bend as OT
import ./LinuxJointOwnerTests.bend as JO
import ./SupervisorProvisionTests.bend as PT

# Synthetic provisioning for the privileged input handoff fixture. The
# authenticated native Barrier source is a separate integration dependency.
# This module runs the real Barrier with the test fixture's trusted facts
# immediately after the synthetic provisioning record has been accepted.
def initial() -> SW.State:
  SW.unprovisioned(JO.stage_issued(JO.owner_stages()), OT.authority(), PT.anchor())

def stage_barrier(step: SW.Step) -> SW.Step:
  match step:
    case SW.Step{state, "PROVISIONED", False{}, "-"}:
      SW.Step{SW.next(SW.frame(state, 0, 110, WT.delivery_payload(WT.delivery_ref()))), "PROVISIONED", False{}, "-"}
    case _: step

def dispatch(state: SW.State, line: String) -> SW.Step:
  stage_barrier(SW.dispatch(state, line))

def next(step: SW.Step) -> SW.State:
  SW.next(step)

def reply(step: SW.Step) -> String:
  SW.reply(step)

def main() -> String:
  reply(dispatch(initial(), "LINUXSUP1\tDRAIN\t0\t0\t0\t0\t-"))
