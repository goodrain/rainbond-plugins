package model

import "testing"

func TestBackupScheduleRoundTrip(t *testing.T) {
	tests := []struct {
		name  string
		input BackupSchedule
	}{
		{"hourly at zero minutes", BackupSchedule{Frequency: Hourly}},
		{"hourly with minutes", BackupSchedule{Frequency: Hourly, Minute: 15}},
		{"daily at midnight", BackupSchedule{Frequency: Daily}},
		{"daily with minutes at midnight", BackupSchedule{Frequency: Daily, Minute: 30}},
		{"daily during daytime", BackupSchedule{Frequency: Daily, Hour: 3, Minute: 30}},
		{"weekly on Sunday at midnight", BackupSchedule{Frequency: Weekly}},
		{"weekly on Sunday during daytime", BackupSchedule{Frequency: Weekly, Hour: 3}},
		{"weekly on Monday at midnight", BackupSchedule{Frequency: Weekly, DayOfWeek: 1}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got BackupSchedule
			cron := tt.input.Cron()
			if err := got.Uncron(cron); err != nil {
				t.Fatal(err)
			}
			if got != tt.input {
				t.Fatalf("Uncron(%q) = %+v, want %+v", cron, got, tt.input)
			}
		})
	}
}
