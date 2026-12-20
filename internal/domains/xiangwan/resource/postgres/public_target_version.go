package resourcepostgres

import activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"

func publicTargetVersionSQL(targetAlias, targetType, relationAlias string) string {
	return activitypostgres.PublicResourceTargetVersionSQL(targetAlias, targetType, relationAlias)
}
