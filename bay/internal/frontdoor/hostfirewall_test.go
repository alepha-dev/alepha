package frontdoor

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func stubUfw(t *testing.T, installed bool, out string, err error) *[]string {
	t.Helper()
	prev := Ufw
	t.Cleanup(func() { Ufw = prev })
	var calls []string
	Ufw = func(_ context.Context, args ...string) ([]byte, bool, error) {
		if !installed {
			return nil, false, nil
		}
		calls = append(calls, strings.Join(args, " "))
		return []byte(out), true, err
	}
	return &calls
}

func TestOpenHostFirewallAllowsTheBridgeToTheListenerOnly(t *testing.T) {
	calls := stubUfw(t, true, "Rule added", nil)
	if err := OpenHostFirewall(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := "allow in on bay-cfd0 to 10.254.254.1 port 7880 proto tcp comment bay front door"
	if len(*calls) != 1 || (*calls)[0] != want {
		t.Fatalf("calls = %v", *calls)
	}
	if UfwAllowCommand() != "sudo ufw allow in on bay-cfd0 to 10.254.254.1 port 7880 proto tcp" {
		t.Fatal(UfwAllowCommand())
	}
}

func TestCloseHostFirewallDeletesTheSameRuleAndToleratesItsAbsence(t *testing.T) {
	calls := stubUfw(t, true, "Could not delete non-existent rule", errors.New("exit status 1"))
	if err := CloseHostFirewall(context.Background()); err != nil {
		t.Fatal(err)
	}
	if (*calls)[0] != "--force delete allow in on bay-cfd0 to 10.254.254.1 port 7880 proto tcp" {
		t.Fatalf("calls = %v", *calls)
	}
	stubUfw(t, true, "ERROR: You need to be root to run this script", errors.New("exit status 1"))
	if err := CloseHostFirewall(context.Background()); err == nil || !strings.Contains(err.Error(), "root") {
		t.Fatalf("err = %v", err)
	}
}

func TestNoUfwNothingToDo(t *testing.T) {
	stubUfw(t, false, "", nil)
	if err := OpenHostFirewall(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := CloseHostFirewall(context.Background()); err != nil {
		t.Fatal(err)
	}
}
