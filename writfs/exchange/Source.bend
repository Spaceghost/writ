import Base
import ../../contrib/rclone/bend/Wire.bend as W

# A grant belongs to one immutable feed. A fresh journal revision names
# each approval even if the seller reuses the same key on the same head.
type Grant is Data:
  Offline{}
  Connected{key: String, generation: U32, remaining: U32, until: U32}

def active(grant: Grant, now: U32) -> Bool:
  match grant:
    case Offline{}: False{}
    case Connected{_, _, remaining, until}: U32.is_gt(remaining, 0) && U32.is_lt(now, until)

def current(grant: Grant, generation: U32) -> Bool:
  match grant:
    case Offline{}: False{}
    case Connected{_, serial, _, _}: U32.is_eq(serial, generation)

def approve(previous: Grant, +key: String, serial: U32, +count: U32, +now: U32) -> Maybe<&2, Grant>:
  do Maybe<&2, Grant>:
    _ : Unit <- W.require(Bool.not(active(previous, now)) && W.token_ok(key) &&
      U32.is_ge(count, 1) && U32.is_le(count, 25) && U32.is_le(now, 4294963695))
    return Connected{key, serial, count, (now + 3600 : U32)}

# A verified signing key is a native fact. The grant and its continued
# applicability come only from the current seller-approved monitor state.
def authorized(+grant: Grant, signer: String, now: U32) -> Bool:
  match grant:
    case Offline{}: False{}
    case Connected{key, _, _, _}: active(grant, now) && String.eq(key, signer)

def consume(ok: Bool, grant: Grant) -> Maybe<&2, Grant>:
  match ok:
    case False{}: None{}
    case True{}:
      match grant:
        case Offline{}: None{}
        case Connected{key, serial, +left, until}:
          Some{Bool.pick(Grant, U32.is_le(left, 1), Offline{}, Connected{key, serial, (left - 1 : U32), until})}

def use(+grant: Grant, signer: String, generation: U32, now: U32) -> Maybe<&2, Grant>:
  consume(current(grant, generation) && authorized(grant, signer, now), grant)
