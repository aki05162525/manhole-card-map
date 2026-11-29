package main

import (
	"fmt"
	"slices"
	"strings"

	"github.com/aki05162525/manhole-card-map/internal/gkp"
)

// CheckSource is the list counter that municheck located, as it was recorded then.
type CheckSource struct {
	Index     int    `json:"index"`
	Place     int    `json:"place"`
	Name      string `json:"name"`
	Original  string `json:"original"`
	Borrowed  bool   `json:"borrowed"`
	Condition string `json:"condition"`
}

func placeCandidateKey(index, place int) string { return fmt.Sprintf("%d/%d", index, place) }

// placeCandidates joins the saved municheck candidates to the counters of the list.
// The row and place numbers find the counter; the name, original address, condition
// and borrowed address recorded with the candidate must still describe it, as
// municheck's validateAddressSource requires. The list's digest does not cover the
// parser, so a changed extraction order would otherwise give one counter the
// coordinate of another.
func placeCandidates(rows []gkp.Row, checks []Check) (map[string]Check, error) {
	byIndex := map[int]gkp.Row{}
	for _, r := range rows {
		byIndex[r.Index] = r
	}
	candidates := map[string]Check{}
	for _, c := range checks {
		s := c.Source
		row, ok := byIndex[c.Index]
		if !ok || s.Index != c.Index {
			return nil, fmt.Errorf("place candidate %d/%d: no such list row; rerun municheck", c.Index, s.Place)
		}
		places := gkp.ParsePlaces(row.Place).Places
		if s.Place < 0 || s.Place >= len(places) {
			return nil, fmt.Errorf("place candidate %d/%d: place out of range (%d places); rerun municheck", c.Index, s.Place, len(places))
		}
		p := places[s.Place]
		// A counter with several addresses has one candidate per address.
		addressMatches := s.Original != "" && slices.Contains(strings.Split(p.Address, " / "), s.Original)
		if p.Name != s.Name || !addressMatches || p.Condition != s.Condition || (p.AddressFrom != nil) != s.Borrowed {
			return nil, fmt.Errorf("place candidate %d/%d: recorded counter %q differs from the list counter %q; rerun municheck", c.Index, s.Place, s.Name, p.Name)
		}
		candidates[placeCandidateKey(c.Index, s.Place)] = c
	}
	return candidates, nil
}
