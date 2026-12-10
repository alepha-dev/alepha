//go:build !linux

package frontdoor

import (
	"errors"
	"fmt"
	"time"
)

// DialFrom needs Linux's network namespaces; a front door runs on Linux only.
func DialFrom(int, string, time.Duration) error {
	return fmt.Errorf("%w: %w", ErrNamespace, errors.New("Linux only"))
}
