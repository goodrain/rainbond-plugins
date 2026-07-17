package service

import (
	"context"
	"strings"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
)

type teamScopeContextKey struct{}
type reportRefreshContextKey struct{}

func WithTeamScope(ctx context.Context, scope model.TeamScope) context.Context {
	return context.WithValue(ctx, teamScopeContextKey{}, normalizeTeamScope(scope))
}

func TeamScopeFromContext(ctx context.Context) (model.TeamScope, bool) {
	scope, ok := ctx.Value(teamScopeContextKey{}).(model.TeamScope)
	return scope, ok && (scope.Strict || len(scope.Teams) > 0)
}

func WithReportRefresh(ctx context.Context) context.Context {
	return context.WithValue(ctx, reportRefreshContextKey{}, true)
}

func reportRefreshFromContext(ctx context.Context) bool {
	refresh, _ := ctx.Value(reportRefreshContextKey{}).(bool)
	return refresh
}

func normalizeTeamScope(scope model.TeamScope) model.TeamScope {
	seen := map[string]struct{}{}
	teams := make([]model.TeamIdentity, 0, len(scope.Teams))
	for _, team := range scope.Teams {
		team.TeamName = strings.TrimSpace(team.TeamName)
		team.TeamAlias = strings.TrimSpace(team.TeamAlias)
		team.TeamDisplayName = strings.TrimSpace(team.TeamDisplayName)
		team.Namespace = strings.TrimSpace(team.Namespace)
		if team.TeamName == "" || team.Namespace == "" {
			continue
		}
		key := team.Namespace + "\x00" + team.TeamName
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		teams = append(teams, team)
	}
	return model.TeamScope{Teams: teams, Strict: scope.Strict}
}

func teamDisplayName(team model.TeamIdentity) string {
	if strings.TrimSpace(team.TeamDisplayName) != "" {
		return strings.TrimSpace(team.TeamDisplayName)
	}
	teamName := strings.TrimSpace(team.TeamName)
	namespace := strings.TrimSpace(team.Namespace)
	teamAlias := strings.TrimSpace(team.TeamAlias)
	if teamAlias != "" && teamAlias != teamName && teamAlias != namespace {
		return teamAlias
	}
	if displayName := knownTeamDisplayName(namespace, teamName, teamAlias); displayName != "" {
		return displayName
	}
	if teamAlias != "" {
		return teamAlias
	}
	return teamName
}

func fallbackTeamDisplayName(displayName, teamName string) string {
	displayName = strings.TrimSpace(displayName)
	teamName = strings.TrimSpace(teamName)
	if displayName != "" && displayName != teamName {
		return displayName
	}
	if known := knownTeamDisplayName(teamName); known != "" {
		return known
	}
	if displayName != "" {
		return displayName
	}
	return teamName
}

func knownTeamDisplayName(values ...string) string {
	for _, value := range values {
		switch strings.TrimSpace(value) {
		case "rbd-system":
			return "系统工作空间"
		case "rbd-plugins":
			return "平台插件"
		case "default":
			return "默认团队"
		}
	}
	return ""
}
