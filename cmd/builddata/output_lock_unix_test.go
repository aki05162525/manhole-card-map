//go:build darwin || dragonfly || freebsd || linux || netbsd || openbsd

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
)

// When another builddata updates card-ids.json after this run first read it,
// reloading under the output lock must preserve the concurrently added ID.
func TestUpdateCardIDsPreservesConcurrentAddition(t *testing.T) {
	t.Chdir("../..")
	dir := t.TempDir()
	ledger := filepath.Join(dir, "ledger.json")
	exportLedger(t, ".", ledger)
	base := buildOptions{
		list:           "data/raw/gkp-list-20261021.html",
		checks:         "data/work/municheck.json",
		date:           "2026-10-21",
		evaluationDate: "2026-11-19",
		reviewList:     "data/raw/gkp-list-20261105.html",
		ledgerPath:     ledger,
		cardIDsPath:    "data/card-ids.json",
		cardImagesPath: "data/card-images.json",
		out:            filepath.Join(dir, "public"),
		internalOut:    filepath.Join(dir, "audit"),
	}
	o := base
	o.out = t.TempDir()
	o.internalOut = t.TempDir()
	o.updateCardIDs = true
	o.cardIDsPath = filepath.Join(t.TempDir(), "card-ids.json")

	rawIDs, err := os.ReadFile(base.cardIDsPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(o.cardIDsPath, rawIDs, 0644); err != nil {
		t.Fatal(err)
	}
	ledgerRaw, err := os.ReadFile(base.ledgerPath)
	if err != nil {
		t.Fatal(err)
	}
	fifo := filepath.Join(t.TempDir(), "places.fifo")
	if err := syscall.Mkfifo(fifo, 0600); err != nil {
		t.Fatal(err)
	}
	o.ledgerPath = fifo

	done := make(chan error, 1)
	go func() {
		done <- build(o)
	}()

	// Open the FIFO for writing: this blocks until build() has read card-ids.json
	// and opened ledgerPath, matching the window before prepareOutputDirs locks.
	writer, err := os.OpenFile(fifo, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	var concurrent CardIDRegistry
	if err := json.Unmarshal(rawIDs, &concurrent); err != nil {
		writer.Close()
		t.Fatal(err)
	}
	concurrent.add([]string{"99-999-Z999"})
	merged, err := json.MarshalIndent(concurrent, "", "  ")
	if err != nil {
		writer.Close()
		t.Fatal(err)
	}
	if err := os.WriteFile(o.cardIDsPath, append(merged, '\n'), 0644); err != nil {
		writer.Close()
		t.Fatal(err)
	}
	if _, err := writer.Write(ledgerRaw); err != nil {
		writer.Close()
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	err = <-done
	if err == nil {
		t.Fatal("expected build to refuse overwriting concurrently added card ID")
	}

	var after CardIDRegistry
	afterRaw, err := os.ReadFile(o.cardIDsPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(afterRaw, &after); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(after.IDs, "99-999-Z999") {
		t.Fatalf("concurrently added card ID was lost: %v", after.IDs)
	}
}
