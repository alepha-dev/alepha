package frontdoor

import "errors"

// ErrNamespace is DialFrom failing to enter the replica's network namespace,
// as opposed to the dial itself failing: nothing was tested.
var ErrNamespace = errors.New("cannot enter the replica's network namespace")
