package service

import (
	"testing"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
)

func TestCalculateScoreFocusesOnCriticalAndHighIssues(t *testing.T) {
	score, detail := calculateScoreWithDetail(model.SeveritySummary{
		Medium: 500,
		Low:    500,
	}, 10, 10)

	if score != 100 {
		t.Fatalf("expected medium and low issues not to deduct score, got score=%d detail=%+v", score, detail)
	}
	if detail.BaseScore != 100 || detail.MinScore != 0 || detail.MaxScore != 100 {
		t.Fatalf("expected score range to be 0-100 from a 100 base score, got %+v", detail)
	}
	if detail.SeverityWeights.Critical != 2 || detail.SeverityWeights.High != 1 || detail.SeverityWeights.Medium != 0 || detail.SeverityWeights.Low != 0 {
		t.Fatalf("unexpected severity weights: %+v", detail.SeverityWeights)
	}
}

func TestCalculateScoreDeductsByHighPriorityRiskDensity(t *testing.T) {
	score, detail := calculateScoreWithDetail(model.SeveritySummary{
		Critical: 10,
		High:     20,
		Medium:   100,
		Low:      100,
	}, 10, 20)

	if detail.WeightedRisk != 40 {
		t.Fatalf("expected weighted risk to count critical*2 + high, got %+v", detail)
	}
	if detail.Deduction != 14 || score != 86 {
		t.Fatalf("expected ceil(40/30*10)=14 deduction and score 86, got score=%d detail=%+v", score, detail)
	}
}

func TestCalculateScoreDeductsNoticeablyWhenManyHighRisksExist(t *testing.T) {
	score, detail := calculateScoreWithDetail(model.SeveritySummary{
		Critical: 7,
		High:     218,
	}, 29, 78)

	if detail.WeightedRisk != 232 || detail.AssetCount != 107 {
		t.Fatalf("expected 232 weighted risk across 107 assets, got %+v", detail)
	}
	if detail.Deduction != 22 || score != 78 {
		t.Fatalf("expected ceil(232/107*10)=22 deduction and score 78, got score=%d detail=%+v", score, detail)
	}
}

func TestCalculateScoreCanReachZeroForExtremeHighPriorityRisk(t *testing.T) {
	score, detail := calculateScoreWithDetail(model.SeveritySummary{
		Critical: 1000,
		High:     1000,
	}, 1, 0)

	if score != 0 || detail.Deduction != 100 {
		t.Fatalf("expected score to clamp at zero with 100 point deduction, got score=%d detail=%+v", score, detail)
	}
}
