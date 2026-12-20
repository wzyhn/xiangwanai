-- Permit the existing audited cancellation command to finalize an instance
-- after all its sessions have already been cancelled.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE xiangwan_instance_cancellation_previews
    DROP CONSTRAINT xiangwan_instance_cancellation_previews_counts_check,
    ADD CONSTRAINT xiangwan_instance_cancellation_previews_counts_check
        CHECK (
            expected_instance_version >= 1
            AND session_count >= 1
            AND target_session_count >= 0
            AND (target_session_count > 0 OR cancelled_registration_count = 0)
            AND already_cancelled_session_count >= 0
            AND session_count
                = target_session_count + already_cancelled_session_count
            AND cancelled_registration_count >= 0
            AND confirmed_registration_count >= 0
            AND active_hold_count >= 0
            AND free_registration_count >= 0
            AND paid_refund_registration_count >= 0
            AND pending_order_count >= 0
            AND unknown_payment_count >= 0
            AND refund_case_count >= 0
            AND requested_refund_cents >= 0
            AND coupon_adjustment_count >= 0
            AND cancelled_registration_count
                = confirmed_registration_count + active_hold_count
            AND confirmed_registration_count
                = free_registration_count
                    + paid_refund_registration_count
                    + coupon_adjustment_count
            AND active_hold_count
                = pending_order_count + unknown_payment_count
            AND refund_case_count = paid_refund_registration_count
            AND (
                (refund_case_count = 0 AND requested_refund_cents = 0)
                OR (refund_case_count > 0 AND requested_refund_cents > 0)
            )
        );

ALTER TABLE xiangwan_instance_cancellation_receipts
    DROP CONSTRAINT xiangwan_instance_cancellation_receipts_counts_check,
    ADD CONSTRAINT xiangwan_instance_cancellation_receipts_counts_check
        CHECK (
            session_count >= 1
            AND newly_cancelled_session_count >= 0
            AND (newly_cancelled_session_count > 0 OR cancelled_registration_count = 0)
            AND already_cancelled_session_count >= 0
            AND session_count
                = newly_cancelled_session_count
                    + already_cancelled_session_count
            AND cancelled_registration_count >= 0
            AND released_confirmed_count >= 0
            AND released_hold_count >= 0
            AND closed_pending_order_count >= 0
            AND refund_case_count >= 0
            AND requested_refund_cents >= 0
            AND coupon_adjustment_count >= 0
            AND cancelled_registration_count
                = released_confirmed_count + released_hold_count
            AND closed_pending_order_count <= released_hold_count
            AND refund_case_count + coupon_adjustment_count
                <= released_confirmed_count
            AND (
                (refund_case_count = 0 AND requested_refund_cents = 0)
                OR (refund_case_count > 0 AND requested_refund_cents > 0)
            )
        );
