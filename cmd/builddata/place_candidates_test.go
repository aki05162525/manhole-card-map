package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The saved municheck candidates are joined to the list by row and place number.
// The number alone must not attach a coordinate to a different counter when the
// list parser or extraction order changes without the list file changing.
func TestBuildRejectsPlaceCandidateWithDifferentIdentity(t *testing.T) {
	t.Chdir("../..")
	dir := t.TempDir()
	ledger := filepath.Join(dir, "ledger.json")
	exportLedger(t, ".", ledger)
	raw, err := os.ReadFile("data/work/municheck.json")
	if err != nil {
		t.Fatal(err)
	}
	var report map[string]json.RawMessage
	if err := json.Unmarshal(raw, &report); err != nil {
		t.Fatal(err)
	}
	var results []map[string]any
	if err := json.Unmarshal(report["results"], &results); err != nil {
		t.Fatal(err)
	}
	target := -1
	for i, r := range results {
		if s, ok := r["source"].(map[string]any); ok && s["condition"] != nil && s["borrowed"] == false {
			target = i
			break
		}
	}
	if target < 0 {
		t.Fatal("no directly addressed candidate with a condition")
	}
	for _, tt := range []struct {
		name   string
		change func(map[string]any)
	}{
		{"current", func(map[string]any) {}},
		{"name", func(s map[string]any) { s["name"] = s["name"].(string) + "（別施設）" }},
		{"original address", func(s map[string]any) { s["original"] = "別の住所" }},
		{"condition", func(s map[string]any) { s["condition"] = "別の条件" }},
		{"borrowed", func(s map[string]any) { s["borrowed"] = true }},
		{"place out of range", func(s map[string]any) { s["place"] = 99 }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var changed []map[string]any
			if err := json.Unmarshal(report["results"], &changed); err != nil {
				t.Fatal(err)
			}
			tt.change(changed[target]["source"].(map[string]any))
			out := map[string]json.RawMessage{}
			for k, v := range report {
				out[k] = v
			}
			if out["results"], err = json.Marshal(changed); err != nil {
				t.Fatal(err)
			}
			b, err := json.Marshal(out)
			if err != nil {
				t.Fatal(err)
			}
			work := t.TempDir()
			checks := filepath.Join(work, "municheck.json")
			if err := os.WriteFile(checks, b, 0644); err != nil {
				t.Fatal(err)
			}
			o := buildOptions{list: "data/raw/gkp-list-20261021.html", checks: checks, date: "2026-10-21", evaluationDate: "2026-11-19", reviewList: "data/raw/gkp-list-20261105.html", ledgerPath: ledger, cardIDsPath: "data/card-ids.json", cardImagesPath: "data/card-images.json", out: filepath.Join(work, "public"), internalOut: filepath.Join(work, "audit")}
			err = build(o)
			if tt.name == "current" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), "place candidate") {
				t.Fatalf("error = %v", err)
			}
		})
	}
}
