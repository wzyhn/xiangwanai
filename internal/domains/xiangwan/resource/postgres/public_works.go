package resourcepostgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"context"
	"database/sql"
	"github.com/google/uuid"
	"strings"
)

var publicWorksPrefix = `WITH authorized(publication_id,relation_id,tenant_id,series_id,instance_id,session_id,relation_kind,content_id,content_revision_at,access_policy,sort_order,expected_target_version,approval_observation_id,snapshot_schema,subject_digest,published_at) AS (` + publishedResourceSelect + `
 WHERE relation.tenant_id=$1 AND relation.relation_kind='excellent_work' AND relation.session_id IS NULL
 AND relation.access_policy='public' AND publication.access_policy='public'
 AND instance.status IN ('completed','archived') AND ` + publicTargetVersionSQL("instance", "instance", "relation") + `
), visible AS (
 SELECT v.work_id,v.instance_id,v.author_id,v.kind,v.cover_image_url,v.published_relation_id,c.public_sort_order,a.published_at,i.title instance_title,i.cover_image_url instance_cover,
 COALESCE(NULLIF(p.nickname,''),'微信用户') author_name,COALESCE(p.avatar_url,'') author_avatar,content.title
 FROM xiangwan_works h
 JOIN xiangwan_work_versions c ON c.tenant_id=h.tenant_id AND c.work_id=h.work_id AND c.version=h.version AND c.deleted_at IS NULL AND c.published_version IS NOT NULL
 JOIN xiangwan_work_versions v ON v.tenant_id=h.tenant_id AND v.work_id=h.work_id AND v.version=c.published_version AND v.published_relation_id=c.published_relation_id
 JOIN authorized a ON a.tenant_id=v.tenant_id AND a.relation_id=v.published_relation_id AND a.instance_id=v.instance_id
 JOIN xiangwan_resource_relations r ON r.tenant_id=a.tenant_id AND r.id=a.relation_id
 JOIN contents content ON content.id=r.content_id AND content.tenant_id=r.tenant_id AND content.principal_id=r.created_by AND content.type='review' AND content.status IN ('active','reviewing') AND content.visibility='private' AND content.metadata->>'product_code'='wq-xiangwan' AND content.updated_at=r.content_revision_at AND content.deleted_at IS NULL
 JOIN xiangwan_activity_instances i ON i.tenant_id=v.tenant_id AND i.id=v.instance_id
 JOIN xiangwan_activity_series s ON s.tenant_id=i.tenant_id AND s.id=i.series_id AND s.status IN ('active','archived')
 JOIN principals p ON p.id=v.author_id AND p.status='active' AND p.deleted_at IS NULL
 WHERE h.tenant_id=$1 AND NOT EXISTS(SELECT 1 FROM content_governance g WHERE g.content_id=content.id)
 AND NOT EXISTS(SELECT 1 FROM xiangwan_data_rights_cases d WHERE d.tenant_id=h.tenant_id AND d.principal_id=v.author_id AND d.request_type='deletion' AND d.status<>'rejected' AND d.request_scope IN ('all_xiangwan_data','activity_participation'))
) `

const publicWorkColumns = `work_id,instance_id,instance_title,author_name,author_avatar,kind,cover_image_url,title,public_sort_order,published_at`

func scanPublicWork(row interface{ Scan(...any) error }) (resource.PublicWork, error) {
	var v resource.PublicWork
	err := row.Scan(&v.ID, &v.InstanceID, &v.InstanceTitle, &v.AuthorName, &v.AuthorAvatar, &v.Kind, &v.CoverImageURL, &v.Title, &v.SortOrder, &v.PublishedAt)
	return v, err
}

func (writer *ReviewResourceWriter) ListPublicWorks(ctx context.Context, q resource.WorkQuery) (resource.PublicWorkPage, error) {
	result := resource.PublicWorkPage{Items: []resource.PublicWork{}, Page: q.Page, PageSize: q.PageSize}
	if writer == nil || writer.db == nil || ctx == nil || !validWorkQuery(q) || q.Status != "" || q.AuthorID != nil {
		return result, resource.ErrInvalidReviewResourceCommand
	}
	tx, err := writer.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	const where = ` FROM visible WHERE ($2::uuid IS NULL OR instance_id=$2) AND ($3='' OR kind=$3)`
	args := []any{writer.tenantID, workNullableID(q.InstanceID), q.Kind}
	if err = tx.QueryRowContext(ctx, publicWorksPrefix+"SELECT count(*)"+where, args...).Scan(&result.Total); err != nil {
		return result, err
	}
	rows, err := tx.QueryContext(ctx, publicWorksPrefix+"SELECT "+publicWorkColumns+where+` ORDER BY public_sort_order,work_id LIMIT $4 OFFSET $5`, append(args, q.PageSize, (q.Page-1)*q.PageSize)...)
	if err != nil {
		return result, err
	}
	for rows.Next() {
		v, err := scanPublicWork(rows)
		if err != nil {
			_ = rows.Close()
			return result, err
		}
		if url, ok := resource.CanonicalReviewImageURL(v.CoverImageURL, writer.externalDomain); ok {
			v.CoverImageURL = url
		} else {
			v.CoverImageURL = ""
		}
		result.Items = append(result.Items, v)
	}
	if err = rows.Err(); err != nil {
		_ = rows.Close()
		return result, err
	}
	if err = rows.Close(); err != nil {
		return result, err
	}
	return result, tx.Commit()
}

func (writer *ReviewResourceWriter) ListPublicWorkActivities(ctx context.Context, page, pageSize int) (resource.PublicWorkActivityPage, error) {
	result := resource.PublicWorkActivityPage{Items: []resource.PublicWorkActivity{}, Page: page, PageSize: pageSize}
	if writer == nil || writer.db == nil || ctx == nil || !validWorkQuery(resource.WorkQuery{Page: page, PageSize: pageSize}) {
		return result, resource.ErrInvalidReviewResourceCommand
	}
	tx, err := writer.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = tx.QueryRowContext(ctx, publicWorksPrefix+`SELECT count(DISTINCT instance_id) FROM visible`, writer.tenantID).Scan(&result.Total); err != nil {
		return result, err
	}
	rows, err := tx.QueryContext(ctx, publicWorksPrefix+`SELECT instance_id,instance_title,instance_cover,count(*) FROM visible GROUP BY instance_id,instance_title,instance_cover ORDER BY max(published_at) DESC,instance_id LIMIT $2 OFFSET $3`, writer.tenantID, pageSize, (page-1)*pageSize)
	if err != nil {
		return result, err
	}
	for rows.Next() {
		var v resource.PublicWorkActivity
		if err = rows.Scan(&v.InstanceID, &v.Title, &v.CoverImageURL, &v.WorkCount); err != nil {
			_ = rows.Close()
			return result, err
		}
		if url, ok := resource.CanonicalReviewImageURL(v.CoverImageURL, writer.externalDomain); ok {
			v.CoverImageURL = url
		} else {
			v.CoverImageURL = ""
		}
		result.Items = append(result.Items, v)
	}
	if err = rows.Err(); err != nil {
		_ = rows.Close()
		return result, err
	}
	if err = rows.Close(); err != nil {
		return result, err
	}
	return result, tx.Commit()
}

func (writer *ReviewResourceWriter) ReadPublicWork(ctx context.Context, id uuid.UUID) (resource.PublicWork, resource.PublicReviewDetail, error) {
	var zero resource.PublicWork
	var empty resource.PublicReviewDetail
	if writer == nil || writer.db == nil || ctx == nil || id == uuid.Nil {
		return zero, empty, resource.ErrInvalidReviewResourceCommand
	}
	tx, err := writer.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return zero, empty, err
	}
	defer func() { _ = tx.Rollback() }()
	meta, err := scanPublicWork(tx.QueryRowContext(ctx, publicWorksPrefix+`SELECT `+publicWorkColumns+` FROM visible WHERE work_id=$2`, writer.tenantID, id))
	if err == sql.ErrNoRows {
		return zero, empty, resource.ErrPublicReviewTargetUnavailable
	}
	if err != nil {
		return zero, empty, err
	}
	var target resource.PastHighlightReviewTarget
	target.InstanceID = meta.InstanceID
	if err = tx.QueryRowContext(ctx, `SELECT series_id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, writer.tenantID, meta.InstanceID).Scan(&target.SeriesID); err != nil {
		return zero, empty, err
	}
	query := strings.ReplaceAll(publicReviewSelect, "relation.relation_kind = 'instance_review'", "relation.relation_kind = 'excellent_work'")
	query = strings.Replace(query, "WHERE relation.access_policy = 'public'", `WHERE relation.access_policy = 'public' AND EXISTS(SELECT 1 FROM xiangwan_works wh JOIN xiangwan_work_versions wc ON wc.tenant_id=wh.tenant_id AND wc.work_id=wh.work_id AND wc.version=wh.version WHERE wh.tenant_id=relation.tenant_id AND wh.work_id=$5 AND wc.deleted_at IS NULL AND wc.published_relation_id=relation.id)`, 1)
	rows, err := tx.QueryContext(ctx, query, writer.tenantID, target.SeriesID, target.InstanceID, nil, id)
	if err != nil {
		return zero, empty, err
	}
	detail, err := scanPublicReview(rows, target, writer.externalDomain)
	if err != nil {
		return zero, empty, err
	}
	if len(detail.Documents) != 1 || detail.Documents[0].Kind != resource.RelationKindExcellentWork {
		return zero, empty, resource.ErrPublicReviewTargetUnavailable
	}
	if url, ok := resource.CanonicalReviewImageURL(meta.CoverImageURL, writer.externalDomain); ok {
		meta.CoverImageURL = url
	} else {
		meta.CoverImageURL = ""
	}
	return meta, detail, tx.Commit()
}
