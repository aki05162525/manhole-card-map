package main

import (
	"os"
	"path/filepath"
	"testing"
)

// A second builddata on the same output directory must not remove the staged
// output or the rollback copy of a run that is still writing.
func TestStartupKeepsStagesOfRunningBuild(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "full.json")
	if err := os.WriteFile(target, []byte("original"), 0644); err != nil {
		t.Fatal(err)
	}
	crashed := filepath.Join(dir, ".builddata-1")
	if err := os.Mkdir(crashed, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(crashed, "previous"), []byte("old"), 0644); err != nil {
		t.Fatal(err)
	}
	release, err := prepareOutputDirs(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(crashed); !os.IsNotExist(err) {
		t.Fatalf("crashed stage kept: %v", err)
	}
	var running outputBatch
	defer running.cleanup()
	if err := running.stage(target, []byte("running")); err != nil {
		t.Fatal(err)
	}
	if second, err := prepareOutputDirs(dir); err == nil {
		second()
		t.Error("second run started on a locked output directory")
	}
	for _, name := range []string{"new", "previous"} {
		if _, err := os.Stat(filepath.Join(running[0].dir, name)); err != nil {
			t.Fatalf("running stage lost %s: %v", name, err)
		}
	}
	if err := running.commit(); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(target); err != nil || string(b) != "running" {
		t.Fatalf("target = %q, %v", b, err)
	}
	running.cleanup()
	release()

	// A stage left by a run that no longer holds the lock is cleaned on the next start.
	if err := os.Mkdir(crashed, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(crashed, "new"), []byte("partial"), 0644); err != nil {
		t.Fatal(err)
	}
	release, err = prepareOutputDirs(dir, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, err := os.Stat(crashed); !os.IsNotExist(err) {
		t.Fatalf("crashed stage kept: %v", err)
	}
}
