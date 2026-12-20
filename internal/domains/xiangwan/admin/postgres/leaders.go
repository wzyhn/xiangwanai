package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people"
	"github.com/wzyhn/xiangwanai/internal/pkg/requestctx"
	"github.com/google/uuid"
)

// Existing, tenant-scoped consumer facts establish membership. No new user
// master, inferred People binding, or duplicate nickname/phone store is made.
const consumerMembership = `(
 EXISTS (SELECT 1 FROM xiangwan_registration_contact_defaults d WHERE d.tenant_id=$1 AND d.principal_id=p.id)
 OR EXISTS (SELECT 1 FROM xiangwan_consumer_profile_candidates c WHERE c.tenant_id=$1 AND c.principal_id=p.id)
 OR EXISTS (SELECT 1 FROM xiangwan_registrations r WHERE r.tenant_id=$1 AND r.principal_id=p.id)
)`

const consumerUserFrom = ` FROM principals p
LEFT JOIN xiangwan_consumer_profiles cp ON cp.tenant_id=$1 AND cp.principal_id=p.id
LEFT JOIN xiangwan_registration_contact_defaults contact ON contact.tenant_id=$1 AND contact.principal_id=p.id
WHERE p.status='active' AND p.deleted_at IS NULL AND ` + consumerMembership

const consumerUserColumns = `p.id, COALESCE(NULLIF(p.nickname,''),'微信用户'), COALESCE(p.avatar_url,''),
 CASE WHEN contact.phone_e164 IS NULL THEN '' ELSE left(contact.phone_e164,3)||'****'||right(contact.phone_e164,4) END,
 COALESCE(cp.occupation,''), COALESCE(cp.introduction,''), COALESCE(cp.tags,'[]'::jsonb)`

var consumerPhonePattern = regexp.MustCompile(`^\+[1-9][0-9]{7,14}$`)

func (catalog *Catalog) SearchConsumerUsers(ctx context.Context, principal admin.Principal, query string, page, pageSize int) (admin.ConsumerUserPage, error) {
	return catalog.searchConsumerUsers(ctx, principal, query, page, pageSize, false)
}

func (catalog *Catalog) SearchConsumerUserOverview(ctx context.Context, principal admin.Principal, query string, page, pageSize int) (admin.ConsumerUserPage, error) {
	return catalog.searchConsumerUsers(ctx, principal, query, page, pageSize, true)
}

func (catalog *Catalog) searchConsumerUsers(ctx context.Context, principal admin.Principal, query string, page, pageSize int, includeOverview bool) (admin.ConsumerUserPage, error) {
	query = strings.TrimSpace(query)
	page, pageSize, err := normalizePage(page, pageSize)
	if !catalog.valid(ctx) || principal.PrincipalID == uuid.Nil || principal.IdentityLinkID == uuid.Nil ||
		err != nil || page-1 > maxPostgresInteger/pageSize || !utf8.ValidString(query) || utf8.RuneCountInString(query) > 120 || strings.IndexFunc(query, unicode.IsControl) >= 0 {
		return admin.ConsumerUserPage{}, admin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.beginAuthorizedRead(ctx, principal)
	if err != nil {
		return admin.ConsumerUserPage{}, err
	}
	defer func() { _ = tx.Rollback() }()
	phone := strings.ReplaceAll(strings.ReplaceAll(query, " ", ""), "-", "")
	if len(phone) == 11 && phone[0] == '1' {
		phone = "+86" + phone
	}
	if !consumerPhonePattern.MatchString(phone) {
		phone = ""
	}
	pattern := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(query) + "%"
	filter := ` AND ($2='' OR p.nickname ILIKE $3 ESCAPE '!' OR cp.occupation ILIKE $3 ESCAPE '!'
 OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(cp.tags,'[]'::jsonb)) tag WHERE tag ILIKE $3 ESCAPE '!')
 OR EXISTS (SELECT 1 FROM xiangwan_registration_snapshots snapshot WHERE snapshot.tenant_id=$1 AND snapshot.principal_id=p.id AND snapshot.contact_name ILIKE $3 ESCAPE '!')
 OR ($4<>'' AND contact.phone_e164=$4))`
	result := admin.ConsumerUserPage{Items: []admin.ConsumerUser{}, Page: page, PageSize: pageSize}
	if err := tx.QueryRowContext(ctx, "SELECT count(*)"+consumerUserFrom+filter, catalog.tenantID, query, pattern, phone).Scan(&result.Total); err != nil {
		return result, fmt.Errorf("count consumer users: %w", err)
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+consumerUserColumns+consumerUserFrom+filter+` ORDER BY p.id LIMIT $5 OFFSET $6`, catalog.tenantID, query, pattern, phone, pageSize, (page-1)*pageSize)
	if err != nil {
		return result, fmt.Errorf("search consumer users: %w", err)
	}
	for rows.Next() {
		item, scanErr := scanConsumerUser(rows)
		if scanErr != nil {
			_ = rows.Close()
			return result, scanErr
		}
		result.Items = append(result.Items, item)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return result, err
	}
	if err := rows.Close(); err != nil {
		return result, err
	}
	if includeOverview {
		if err := fillConsumerUserActivityOverviews(ctx, tx, catalog.tenantID, result.Items); err != nil {
			return result, err
		}
	}
	// Neither the query nor its phone/name/tag values enter the audit.
	if err := catalog.auditUserRead(ctx, tx, principal, "consumer_user.search", catalog.tenantID, len(result.Items)); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}

func scanConsumerUser(row interface{ Scan(...any) error }) (admin.ConsumerUser, error) {
	var value admin.ConsumerUser
	var tags []byte
	if err := row.Scan(&value.ID, &value.Nickname, &value.AvatarURL, &value.PhoneMasked, &value.Occupation, &value.Introduction, &tags); err != nil {
		return value, fmt.Errorf("read consumer user: %w", err)
	}
	if err := json.Unmarshal(tags, &value.Tags); err != nil {
		return value, err
	}
	return value, nil
}

func (catalog *Catalog) GetConsumerUserActivities(ctx context.Context, principal admin.Principal, userID uuid.UUID, page, pageSize int) (admin.UserActivityPage, error) {
	return catalog.ListConsumerUserActivities(ctx, principal, userID, admin.UserActivityFilter{}, page, pageSize)
}

func (catalog *Catalog) ListConsumerUserActivities(ctx context.Context, principal admin.Principal, userID uuid.UUID, filter admin.UserActivityFilter, page, pageSize int) (admin.UserActivityPage, error) {
	page, pageSize, err := normalizePage(page, pageSize)
	if !catalog.valid(ctx) || principal.PrincipalID == uuid.Nil || principal.IdentityLinkID == uuid.Nil || userID == uuid.Nil || !admin.ValidUserActivityFilter(filter) || err != nil || page-1 > maxPostgresInteger/pageSize {
		return admin.UserActivityPage{}, admin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.beginAuthorizedRead(ctx, principal)
	if err != nil {
		return admin.UserActivityPage{}, err
	}
	defer func() { _ = tx.Rollback() }()
	user, err := scanConsumerUser(tx.QueryRowContext(ctx, "SELECT "+consumerUserColumns+consumerUserFrom+" AND p.id=$2", catalog.tenantID, userID))
	if errors.Is(err, sql.ErrNoRows) {
		return admin.UserActivityPage{}, admin.ErrTargetNotFound
	}
	if err != nil {
		return admin.UserActivityPage{}, err
	}
	result := admin.UserActivityPage{User: user, Items: []admin.UserActivity{}, Page: page, PageSize: pageSize}
	// Roster versions are immutable, but a save may concern a different person
	// or display order. Only this user's membership/role transitions set its date.
	const history = `WITH user_states AS (
 SELECT v.instance_id,v.version,v.created_at,assignment.role,assignment.role_name
 FROM xiangwan_instance_leader_versions v
 LEFT JOIN LATERAL (
   SELECT item->>'role' role,item->>'role_name' role_name FROM jsonb_array_elements(v.items) item
   WHERE item->>'user_id'=$2::text
 ) assignment ON TRUE
 WHERE v.tenant_id=$1
), compared AS (
 SELECT *,lag(role) OVER (PARTITION BY instance_id ORDER BY version) previous_role,
 lag(role_name) OVER (PARTITION BY instance_id ORDER BY version) previous_role_name FROM user_states
), last_change AS (
 SELECT DISTINCT ON (instance_id) instance_id,created_at,
 COALESCE(role,previous_role) role,COALESCE(role_name,previous_role_name) role_name,CASE WHEN role IS NULL THEN 'revoked' ELSE 'active' END status
 FROM compared WHERE role IS DISTINCT FROM previous_role ORDER BY instance_id,version DESC
), activities AS (
 SELECT r.id::text id,r.instance_id,r.session_id,i.title||' · '||s.title title,
 'registration' kind,r.participation_status status,'' role,'' role_name,r.created_at occurred_at
 FROM xiangwan_registrations r JOIN xiangwan_activity_instances i ON i.tenant_id=r.tenant_id AND i.id=r.instance_id
 JOIN xiangwan_activity_sessions s ON s.tenant_id=r.tenant_id AND s.id=r.session_id
 WHERE r.tenant_id=$1 AND r.principal_id=$2::uuid
 UNION ALL
 SELECT h.instance_id::text||':leader',h.instance_id,NULL::uuid,i.title,'identity',
 h.status,h.role,COALESCE((SELECT u.role_name FROM user_states u WHERE u.instance_id=h.instance_id ORDER BY u.version DESC LIMIT 1),h.role_name,'') role_name,h.created_at FROM last_change h
 JOIN xiangwan_activity_instances i ON i.tenant_id=$1 AND i.id=h.instance_id
) `
	const filtered = ` FROM activities WHERE ($3='' OR kind=$3) AND ($4='' OR status=$4) AND ($5='' OR role=$5)`
	if err := tx.QueryRowContext(ctx, history+"SELECT count(*)"+filtered, catalog.tenantID, userID, filter.Kind, filter.Status, filter.Role).Scan(&result.Total); err != nil {
		return result, err
	}
	result.Summary.CurrentRoles = []admin.UserActivityRoleCount{}
	if err := tx.QueryRowContext(ctx, `SELECT
 (SELECT count(*) FROM xiangwan_registrations WHERE tenant_id=$1 AND principal_id=$2 AND participation_status='confirmed'),
 (SELECT count(DISTINCT session_id) FROM xiangwan_checkins WHERE tenant_id=$1 AND principal_id=$2 AND checkin_status='checked_in')`, catalog.tenantID, userID).Scan(&result.Summary.ConfirmedRegistrations, &result.Summary.AttendedSessions); err != nil {
		return result, err
	}
	roles, err := tx.QueryContext(ctx, history+`SELECT role,count(*) FROM activities WHERE kind='identity' AND status='active' GROUP BY role ORDER BY role`, catalog.tenantID, userID)
	if err != nil {
		return result, err
	}
	for roles.Next() {
		var role admin.UserActivityRoleCount
		if err := roles.Scan(&role.Role, &role.Count); err != nil {
			_ = roles.Close()
			return result, err
		}
		result.Summary.CurrentRoles = append(result.Summary.CurrentRoles, role)
	}
	if err := roles.Err(); err != nil {
		_ = roles.Close()
		return result, err
	}
	if err := roles.Close(); err != nil {
		return result, err
	}
	rows, err := tx.QueryContext(ctx, history+`SELECT id,instance_id,session_id,title,kind,status,role,role_name,occurred_at`+filtered+` ORDER BY occurred_at DESC,id DESC LIMIT $6 OFFSET $7`, catalog.tenantID, userID, filter.Kind, filter.Status, filter.Role, pageSize, (page-1)*pageSize)
	if err != nil {
		return result, err
	}
	for rows.Next() {
		var item admin.UserActivity
		var session uuid.NullUUID
		if err := rows.Scan(&item.ID, &item.InstanceID, &session, &item.Title, &item.Kind, &item.Status, &item.Role, &item.RoleName, &item.OccurredAt); err != nil {
			_ = rows.Close()
			return result, err
		}
		if session.Valid {
			item.SessionID = &session.UUID
		}
		result.Items = append(result.Items, item)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return result, err
	}
	if err := rows.Close(); err != nil {
		return result, err
	}
	if err := catalog.auditUserRead(ctx, tx, principal, "consumer_user.activities_read", userID, len(result.Items)); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}

func (catalog *Catalog) auditUserRead(ctx context.Context, tx *sql.Tx, principal admin.Principal, action string, target uuid.UUID, count int) error {
	requestID := requestctx.RequestID(ctx)
	if requestID == "" {
		requestID = uuid.NewString()
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events
 (id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at)
 VALUES($1,$2,$3,$4,'consumer_user',$5,$6,jsonb_build_object('identity_link_id',$7::text,'returned',$8::integer),$9,$9)`, uuid.New(), catalog.tenantID, principal.PrincipalID, action, target, requestID, principal.IdentityLinkID.String(), count, catalog.now().UTC())
	return err
}

func (catalog *Catalog) GetInstanceLeaders(ctx context.Context, principal admin.Principal, instanceID uuid.UUID) (admin.InstanceLeaders, error) {
	if !catalog.valid(ctx) || principal.PrincipalID == uuid.Nil || principal.IdentityLinkID == uuid.Nil || instanceID == uuid.Nil {
		return admin.InstanceLeaders{}, admin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.beginAuthorizedRead(ctx, principal)
	if err != nil {
		return admin.InstanceLeaders{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2)`, catalog.tenantID, instanceID).Scan(&exists); err != nil {
		return admin.InstanceLeaders{}, err
	}
	if !exists {
		return admin.InstanceLeaders{}, admin.ErrTargetNotFound
	}
	result, err := catalog.readInstanceLeaders(ctx, tx, instanceID)
	if err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}

func (catalog *Catalog) readInstanceLeaders(ctx context.Context, tx *sql.Tx, instanceID uuid.UUID) (admin.InstanceLeaders, error) {
	result := admin.InstanceLeaders{Items: []admin.InstanceLeader{}}
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT version,items FROM xiangwan_instance_leader_versions WHERE tenant_id=$1 AND instance_id=$2 ORDER BY version DESC LIMIT 1`, catalog.tenantID, instanceID).Scan(&result.Version, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	var items []people.LeaderAssignment
	if err := json.Unmarshal(raw, &items); err != nil {
		return result, err
	}
	// One batched read; even unavailable consumers stay removable in admin.
	rows, err := tx.QueryContext(ctx, `SELECT p.id,COALESCE(NULLIF(p.nickname,''),'微信用户'),COALESCE(p.avatar_url,'') FROM principals p WHERE p.id IN (SELECT (a->>'user_id')::uuid FROM jsonb_array_elements($2::jsonb) a) AND p.status='active' AND p.deleted_at IS NULL AND `+consumerMembership, catalog.tenantID, string(raw))
	if err != nil {
		return result, err
	}
	users := map[uuid.UUID]admin.ConsumerUser{}
	for rows.Next() {
		var u admin.ConsumerUser
		if err := rows.Scan(&u.ID, &u.Nickname, &u.AvatarURL); err != nil {
			_ = rows.Close()
			return result, err
		}
		users[u.ID] = u
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return result, err
	}
	if err := rows.Close(); err != nil {
		return result, err
	}
	for _, item := range items {
		u, ok := users[item.UserID]
		if !ok {
			u.Nickname = "用户已不可用"
		}
		result.Items = append(result.Items, admin.InstanceLeader{LeaderAssignment: item, Nickname: u.Nickname, AvatarURL: u.AvatarURL, Available: ok})
	}
	return result, nil
}

func (catalog *Catalog) appendInstanceLeaders(ctx context.Context, tx *sql.Tx, instanceID, actorID uuid.UUID, version int64, items []people.LeaderAssignment) error {
	items, err := catalog.resolvePresentationRoles(ctx, tx, instanceID, items)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return err
	}
	// Lock the selected, real consumers. A phone/name is never an identity input.
	rows, err := tx.QueryContext(ctx, `SELECT p.id FROM principals p WHERE p.id IN (SELECT (a->>'user_id')::uuid FROM jsonb_array_elements($2::jsonb) a) AND p.status='active' AND p.deleted_at IS NULL AND `+consumerMembership+` ORDER BY p.id FOR SHARE OF p`, catalog.tenantID, string(raw))
	if err != nil {
		return err
	}
	count := 0
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return err
		}
		count++
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if count != len(items) {
		return admin.ErrTargetNotFound
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_instance_leader_versions(tenant_id,instance_id,version,items,created_by,created_at) VALUES($1,$2,$3,$4::jsonb,$5,$6)`, catalog.tenantID, instanceID, version, string(raw), actorID, catalog.now().UTC())
	return err
}

func (catalog *Catalog) SaveInstanceLeaders(ctx context.Context, command admin.SaveInstanceLeadersCommand) (result admin.InstanceLeaders, resultErr error) {
	defer func() {
		resultErr = catalog.auditRejectedCommand(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, "instance_leaders.save", "instance", command.InstanceID, command.RequestID, resultErr)
	}()
	items, err := people.NormalizeLeaderAssignments(command.Items)
	if !catalog.valid(ctx) || !validWriteIdentity(command.ActorID, command.IdentityLinkID, command.OperationID, command.RequestID) || command.InstanceID == uuid.Nil || command.ExpectedVersion < 0 || err != nil {
		return result, admin.ErrInvalidCatalogRequest
	}
	digest, err := commandDigest(struct {
		InstanceID      uuid.UUID
		ExpectedVersion int64
		Items           []people.LeaderAssignment
	}{command.InstanceID, command.ExpectedVersion, items})
	if err != nil {
		return result, err
	}
	tx, err := catalog.beginActivityWrite(ctx, command.ActorID, command.IdentityLinkID, command.OperationID)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if receipt, replay, err := readOperation[operationResult[admin.InstanceLeaders]](ctx, tx, catalog.tenantID, command.ActorID, command.OperationID, "instance_leaders.save", digest); err != nil {
		return result, err
	} else if replay {
		if err := tx.Commit(); err != nil {
			return result, err
		}
		return receipt.Value, nil
	}
	var status string
	err = tx.QueryRowContext(ctx, `SELECT status FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, catalog.tenantID, command.InstanceID).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return result, admin.ErrTargetNotFound
	}
	if err != nil {
		return result, err
	}
	if status == "archived" || status == "cancelled" {
		return result, admin.ErrVersionConflict
	}
	var current int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(max(version),0) FROM xiangwan_instance_leader_versions WHERE tenant_id=$1 AND instance_id=$2`, catalog.tenantID, command.InstanceID).Scan(&current); err != nil {
		return result, err
	}
	if current != command.ExpectedVersion {
		return result, admin.ErrVersionConflict
	}
	if err := catalog.appendInstanceLeaders(ctx, tx.Tx, command.InstanceID, command.ActorID, current+1, items); err != nil {
		return result, err
	}
	result, err = catalog.readInstanceLeaders(ctx, tx.Tx, command.InstanceID)
	if err != nil {
		return result, err
	}
	if err := writeOperationAndAudit(ctx, tx, catalog.tenantID, command.ActorID, command.IdentityLinkID, command.OperationID, "instance_leaders.save", digest, operationResult[admin.InstanceLeaders]{Value: result}, command.InstanceID, result.Version, command.RequestID, catalog.now().UTC()); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}
