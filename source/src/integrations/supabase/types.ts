export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      audit_log: {
        Row: {
          action: string
          actor_id: string | null
          created_at: string
          details: Json | null
          entity: string
          entity_id: string | null
          id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          details?: Json | null
          entity: string
          entity_id?: string | null
          id?: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          details?: Json | null
          entity?: string
          entity_id?: string | null
          id?: string
        }
        Relationships: []
      }
      ds_ident_attempt: {
        Row: {
          actual_cad: number | null
          actual_credits: number | null
          created_at: string
          credits: number
          dispatch_claimed: boolean
          grant_id: string
          id: string
          operation: string
          quota_id: string | null
          rate_snapshot: number | null
          request_item_id: string | null
          reserved_cad: number
          result: Json | null
          state: string
        }
        ComputedFields: never
        Insert: {
          actual_cad?: number | null
          actual_credits?: number | null
          created_at?: string
          credits: number
          dispatch_claimed?: boolean
          grant_id: string
          id?: string
          operation: string
          quota_id?: string | null
          rate_snapshot?: number | null
          request_item_id?: string | null
          reserved_cad: number
          result?: Json | null
          state: string
        }
        Update: {
          actual_cad?: number | null
          actual_credits?: number | null
          created_at?: string
          credits?: number
          dispatch_claimed?: boolean
          grant_id?: string
          id?: string
          operation?: string
          quota_id?: string | null
          rate_snapshot?: number | null
          request_item_id?: string | null
          reserved_cad?: number
          result?: Json | null
          state?: string
        }
        Relationships: [
          {
            foreignKeyName: "ds_ident_attempt_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "ds_ident_grant"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ds_ident_attempt_quota_id_fkey"
            columns: ["quota_id"]
            isOneToOne: false
            referencedRelation: "ds_ident_quota"
            referencedColumns: ["id"]
          },
        ]
      }
      ds_ident_grant: {
        Row: {
          call_cap: number
          credit_cap: number
          detail_cost: number
          enabled: boolean
          evidence_ref: string
          expected_gtin: string | null
          expires_at: string
          id: string
          item_id: string
          product_id: string | null
          provider: string
          purpose: string
          quota_id: string | null
          rate_cad: number
          reference: string
          search_cost: number
          store_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          call_cap: number
          credit_cap: number
          detail_cost: number
          enabled?: boolean
          evidence_ref: string
          expected_gtin?: string | null
          expires_at: string
          id?: string
          item_id: string
          product_id?: string | null
          provider: string
          purpose?: string
          quota_id?: string | null
          rate_cad: number
          reference: string
          search_cost: number
          store_id?: string | null
          user_id: string
        }
        Update: {
          call_cap?: number
          credit_cap?: number
          detail_cost?: number
          enabled?: boolean
          evidence_ref?: string
          expected_gtin?: string | null
          expires_at?: string
          id?: string
          item_id?: string
          product_id?: string | null
          provider?: string
          purpose?: string
          quota_id?: string | null
          rate_cad?: number
          reference?: string
          search_cost?: number
          store_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ds_ident_grant_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "receipt_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ds_ident_grant_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ds_ident_grant_quota_id_fkey"
            columns: ["quota_id"]
            isOneToOne: false
            referencedRelation: "ds_ident_quota"
            referencedColumns: ["id"]
          },
        ]
      }
      ds_ident_quota: {
        Row: {
          account_ref: string
          credit_cap: number
          enabled: boolean
          ends_at: string
          id: string
          provider: string
          starts_at: string
          used: number
        }
        ComputedFields: never
        Insert: {
          account_ref: string
          credit_cap: number
          enabled?: boolean
          ends_at: string
          id?: string
          provider: string
          starts_at: string
          used?: number
        }
        Update: {
          account_ref?: string
          credit_cap?: number
          enabled?: boolean
          ends_at?: string
          id?: string
          provider?: string
          starts_at?: string
          used?: number
        }
        Relationships: []
      }
      ds_ident_reconciliation: {
        Row: {
          attempt_id: string
          billed_credits: number
          evidence: NonNullable<Json>
          id: string
          outcome: string
          recorded_at: string
          released_cad: number
          released_credits: number
        }
        ComputedFields: never
        Insert: {
          attempt_id: string
          billed_credits: number
          evidence: NonNullable<Json>
          id?: string
          outcome: string
          recorded_at?: string
          released_cad: number
          released_credits: number
        }
        Update: {
          attempt_id?: string
          billed_credits?: number
          evidence?: NonNullable<Json>
          id?: string
          outcome?: string
          recorded_at?: string
          released_cad?: number
          released_credits?: number
        }
        Relationships: [
          {
            foreignKeyName: "ds_ident_reconciliation_attempt_id_fkey"
            columns: ["attempt_id"]
            isOneToOne: true
            referencedRelation: "ds_ident_attempt"
            referencedColumns: ["id"]
          },
        ]
      }
      eligibility_assessments: {
        Row: {
          created_at: string
          id: string
          policy_id: string | null
          potential_amount: number
          reasons: NonNullable<Json>
          status: string
          verification_id: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          policy_id?: string | null
          potential_amount?: number
          reasons?: NonNullable<Json>
          status: string
          verification_id: string
          watch_id: string
        }
        Update: {
          created_at?: string
          id?: string
          policy_id?: string | null
          potential_amount?: number
          reasons?: NonNullable<Json>
          status?: string
          verification_id?: string
          watch_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "eligibility_assessments_policy_id_fkey"
            columns: ["policy_id"]
            isOneToOne: false
            referencedRelation: "policies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "eligibility_assessments_verification_id_fkey"
            columns: ["verification_id"]
            isOneToOne: false
            referencedRelation: "price_verifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "eligibility_assessments_watch_id_fkey"
            columns: ["watch_id"]
            isOneToOne: false
            referencedRelation: "price_watches"
            referencedColumns: ["id"]
          },
        ]
      }
      engine_controls: {
        Row: {
          consecutive_failures: number
          details: NonNullable<Json>
          engine_key: string
          lease_expires_at: string | null
          lease_owner: string | null
          pause_reason: string | null
          paused_until: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          consecutive_failures?: number
          details?: NonNullable<Json>
          engine_key: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          pause_reason?: string | null
          paused_until?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          consecutive_failures?: number
          details?: NonNullable<Json>
          engine_key?: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          pause_reason?: string | null
          paused_until?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      job_events: {
        Row: {
          checkpoint: string
          created_at: string
          details: NonNullable<Json>
          duration_ms: number | null
          event: string
          id: string
          job_id: string
          receipt_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          checkpoint: string
          created_at?: string
          details?: NonNullable<Json>
          duration_ms?: number | null
          event: string
          id?: string
          job_id: string
          receipt_id?: string | null
          user_id: string
        }
        Update: {
          checkpoint?: string
          created_at?: string
          details?: NonNullable<Json>
          duration_ms?: number | null
          event?: string
          id?: string
          job_id?: string
          receipt_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_events_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_events_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "receipts"
            referencedColumns: ["id"]
          },
        ]
      }
      job_wakeups: {
        Row: {
          created_at: string
          token: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          token?: string
        }
        Update: {
          created_at?: string
          token?: string
        }
        Relationships: []
      }
      jobs: {
        Row: {
          attempts: number
          checkpoint: string
          completed_at: string | null
          created_at: string
          deadline_at: string
          id: string
          idempotency_key: string | null
          kind: string
          last_error: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          metrics: NonNullable<Json>
          next_action: string | null
          priority: number
          receipt_id: string | null
          run_after: string
          started_at: string | null
          status: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          checkpoint?: string
          completed_at?: string | null
          created_at?: string
          deadline_at?: string
          id?: string
          idempotency_key?: string | null
          kind: string
          last_error?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          metrics?: NonNullable<Json>
          next_action?: string | null
          priority?: number
          receipt_id?: string | null
          run_after?: string
          started_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          attempts?: number
          checkpoint?: string
          completed_at?: string | null
          created_at?: string
          deadline_at?: string
          id?: string
          idempotency_key?: string | null
          kind?: string
          last_error?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          metrics?: NonNullable<Json>
          next_action?: string | null
          priority?: number
          receipt_id?: string | null
          run_after?: string
          started_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "jobs_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "receipts"
            referencedColumns: ["id"]
          },
        ]
      }
      launch_dispatch_context: {
        Row: {
          attempt: number
          context_id: string
          context_snapshot: NonNullable<Json>
          dispatched_at: string
          task_id: string
        }
        ComputedFields: never
        Insert: {
          attempt: number
          context_id: string
          context_snapshot: NonNullable<Json>
          dispatched_at?: string
          task_id: string
        }
        Update: {
          attempt?: number
          context_id?: string
          context_snapshot?: NonNullable<Json>
          dispatched_at?: string
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "launch_dispatch_context_task_id_attempt_fkey"
            columns: ["task_id", "attempt"]
            isOneToOne: true
            referencedRelation: "pe22_dispatches"
            referencedColumns: ["task_id", "attempt"]
          },
        ]
      }
      launch_pilot_control: {
        Row: {
          collection_enabled: boolean
          collection_expires_at: string | null
          collection_free_evidence: string | null
          collection_internal_rights_ref: string | null
          collection_max_calls: number
          collection_publish: boolean
          collection_quota_id: string | null
          enabled: boolean
          singleton: boolean
          watch_id: string | null
        }
        ComputedFields: never
        Insert: {
          collection_enabled?: boolean
          collection_expires_at?: string | null
          collection_free_evidence?: string | null
          collection_internal_rights_ref?: string | null
          collection_max_calls?: number
          collection_publish?: boolean
          collection_quota_id?: string | null
          enabled?: boolean
          singleton?: boolean
          watch_id?: string | null
        }
        Update: {
          collection_enabled?: boolean
          collection_expires_at?: string | null
          collection_free_evidence?: string | null
          collection_internal_rights_ref?: string | null
          collection_max_calls?: number
          collection_publish?: boolean
          collection_quota_id?: string | null
          enabled?: boolean
          singleton?: boolean
          watch_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "launch_pilot_control_collection_quota_id_fkey"
            columns: ["collection_quota_id"]
            isOneToOne: false
            referencedRelation: "ds_ident_quota"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "launch_pilot_control_watch_id_fkey"
            columns: ["watch_id"]
            isOneToOne: false
            referencedRelation: "price_watches"
            referencedColumns: ["id"]
          },
        ]
      }
      launch_publication_journal: {
        Row: {
          attempt: number
          evidence: NonNullable<Json>
          observation_id: string
          task_id: string
        }
        ComputedFields: never
        Insert: {
          attempt: number
          evidence: NonNullable<Json>
          observation_id: string
          task_id: string
        }
        Update: {
          attempt?: number
          evidence?: NonNullable<Json>
          observation_id?: string
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "launch_publication_journal_observation_id_fkey"
            columns: ["observation_id"]
            isOneToOne: true
            referencedRelation: "price_observations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "launch_publication_journal_task_id_attempt_fkey"
            columns: ["task_id", "attempt"]
            isOneToOne: true
            referencedRelation: "pe33_ledger"
            referencedColumns: ["task_id", "attempt"]
          },
        ]
      }
      launch_user_display_rights: {
        Row: {
          evidence_ref: string
          provider: string
          valid_until: string
        }
        ComputedFields: never
        Insert: {
          evidence_ref: string
          provider: string
          valid_until: string
        }
        Update: {
          evidence_ref?: string
          provider?: string
          valid_until?: string
        }
        Relationships: []
      }
      merchant_match_requalifications: {
        Row: {
          closed_at: string | null
          grant_id: string
          gtin: string
          id: string
          match_id: string
          new_ref: string | null
          opened_at: string
          previous: NonNullable<Json>
          provider: string
          reasons: NonNullable<Json>
          state: string
        }
        ComputedFields: never
        Insert: {
          closed_at?: string | null
          grant_id: string
          gtin: string
          id?: string
          match_id: string
          new_ref?: string | null
          opened_at?: string
          previous: NonNullable<Json>
          provider: string
          reasons?: NonNullable<Json>
          state?: string
        }
        Update: {
          closed_at?: string | null
          grant_id?: string
          gtin?: string
          id?: string
          match_id?: string
          new_ref?: string | null
          opened_at?: string
          previous?: NonNullable<Json>
          provider?: string
          reasons?: NonNullable<Json>
          state?: string
        }
        Relationships: [
          {
            foreignKeyName: "merchant_match_requalifications_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "ds_ident_grant"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "merchant_match_requalifications_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "merchant_product_matches"
            referencedColumns: ["id"]
          },
        ]
      }
      merchant_product_matches: {
        Row: {
          evidence: NonNullable<Json>
          gtin: string
          id: string
          merchant_id: string
          merchant_ref: string
          product_id: string
          provider: string
          status: string
          title: string
          updated_at: string
          url: string | null
          variant_key: string
          verified_at: string
        }
        ComputedFields: never
        Insert: {
          evidence: NonNullable<Json>
          gtin: string
          id?: string
          merchant_id: string
          merchant_ref: string
          product_id: string
          provider: string
          status?: string
          title: string
          updated_at?: string
          url?: string | null
          variant_key?: string
          verified_at?: string
        }
        Update: {
          evidence?: NonNullable<Json>
          gtin?: string
          id?: string
          merchant_id?: string
          merchant_ref?: string
          product_id?: string
          provider?: string
          status?: string
          title?: string
          updated_at?: string
          url?: string | null
          variant_key?: string
          verified_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "merchant_product_matches_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "merchant_product_matches_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      merchants: {
        Row: {
          country: string
          created_at: string
          id: string
          is_launch: boolean
          name: string
          official_domain: string | null
        }
        ComputedFields: never
        Insert: {
          country?: string
          created_at?: string
          id?: string
          is_launch?: boolean
          name: string
          official_domain?: string | null
        }
        Update: {
          country?: string
          created_at?: string
          id?: string
          is_launch?: boolean
          name?: string
          official_domain?: string | null
        }
        Relationships: []
      }
      monitoring_authorizations: {
        Row: {
          authorized_at: string
          context_id: string
          deadline: string
          revoked_at: string | null
          user_id: string
          watch_id: string
          watch_key: string
        }
        ComputedFields: never
        Insert: {
          authorized_at?: string
          context_id: string
          deadline: string
          revoked_at?: string | null
          user_id: string
          watch_id: string
          watch_key: string
        }
        Update: {
          authorized_at?: string
          context_id?: string
          deadline?: string
          revoked_at?: string | null
          user_id?: string
          watch_id?: string
          watch_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "monitoring_authorizations_context_id_fkey"
            columns: ["context_id"]
            isOneToOne: false
            referencedRelation: "price_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_authorizations_user_id_watch_key_fkey"
            columns: ["user_id", "watch_key"]
            isOneToOne: true
            referencedRelation: "monitoring_quota_reservations"
            referencedColumns: ["user_id", "watch_key"]
          },
          {
            foreignKeyName: "monitoring_authorizations_watch_id_fkey"
            columns: ["watch_id"]
            isOneToOne: true
            referencedRelation: "price_watches"
            referencedColumns: ["id"]
          },
        ]
      }
      monitoring_quota_periods: {
        Row: {
          ends_at: string
          granted: number
          id: string
          starts_at: string
          used: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          ends_at: string
          granted: number
          id?: string
          starts_at: string
          used?: number
          user_id: string
        }
        Update: {
          ends_at?: string
          granted?: number
          id?: string
          starts_at?: string
          used?: number
          user_id?: string
        }
        Relationships: []
      }
      monitoring_quota_reservations: {
        Row: {
          period_id: string
          reserved_at: string
          user_id: string
          watch_key: string
        }
        ComputedFields: never
        Insert: {
          period_id: string
          reserved_at?: string
          user_id: string
          watch_key: string
        }
        Update: {
          period_id?: string
          reserved_at?: string
          user_id?: string
          watch_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "monitoring_quota_reservations_period_id_fkey"
            columns: ["period_id"]
            isOneToOne: false
            referencedRelation: "monitoring_quota_periods"
            referencedColumns: ["id"]
          },
        ]
      }
      monitoring_revocation_audit: {
        Row: {
          revoked_at: string
          user_id: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          revoked_at: string
          user_id: string
          watch_id: string
        }
        Update: {
          revoked_at?: string
          user_id?: string
          watch_id?: string
        }
        Relationships: []
      }
      notifications: {
        Row: {
          body: string
          created_at: string
          dedupe_key: string
          id: string
          kind: string
          opportunity_id: string | null
          push_status: string
          read_at: string | null
          receipt_id: string | null
          title: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          dedupe_key: string
          id?: string
          kind: string
          opportunity_id?: string | null
          push_status?: string
          read_at?: string | null
          receipt_id?: string | null
          title: string
          user_id: string
        }
        Update: {
          body?: string
          created_at?: string
          dedupe_key?: string
          id?: string
          kind?: string
          opportunity_id?: string | null
          push_status?: string
          read_at?: string | null
          receipt_id?: string | null
          title?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_opportunity_id_fkey"
            columns: ["opportunity_id"]
            isOneToOne: false
            referencedRelation: "refund_opportunities"
            referencedColumns: ["id"]
          },
        ]
      }
      ocr_expense_ledger: {
        Row: {
          amount_cad: number | null
          billing_status: string
          completed_at: string | null
          id: string
          input_tokens: number | null
          model: string | null
          output_tokens: number | null
          provider: string
          reserved_at: string
          total_tokens: number | null
        }
        ComputedFields: never
        Insert: {
          amount_cad?: number | null
          billing_status?: string
          completed_at?: string | null
          id?: string
          input_tokens?: number | null
          model?: string | null
          output_tokens?: number | null
          provider?: string
          reserved_at?: string
          total_tokens?: number | null
        }
        Update: {
          amount_cad?: number | null
          billing_status?: string
          completed_at?: string | null
          id?: string
          input_tokens?: number | null
          model?: string | null
          output_tokens?: number | null
          provider?: string
          reserved_at?: string
          total_tokens?: number | null
        }
        Relationships: []
      }
      ocr_reservation_budget: {
        Row: {
          daily_limit: number | null
          singleton: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          daily_limit?: number | null
          singleton?: boolean
          updated_at?: string
        }
        Update: {
          daily_limit?: number | null
          singleton?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      ocr_reservation_daily_count: {
        Row: {
          day_utc: string
          used: number
        }
        ComputedFields: never
        Insert: {
          day_utc: string
          used: number
        }
        Update: {
          day_utc?: string
          used?: number
        }
        Relationships: []
      }
      pe22_dispatches: {
        Row: {
          attempt: number
          charged: number | null
          reserved: number
          shared_quota_id: string | null
          state: string
          task_id: string
          worker: string
        }
        ComputedFields: never
        Insert: {
          attempt: number
          charged?: number | null
          reserved: number
          shared_quota_id?: string | null
          state: string
          task_id: string
          worker: string
        }
        Update: {
          attempt?: number
          charged?: number | null
          reserved?: number
          shared_quota_id?: string | null
          state?: string
          task_id?: string
          worker?: string
        }
        Relationships: [
          {
            foreignKeyName: "pe22_dispatches_shared_quota_id_fkey"
            columns: ["shared_quota_id"]
            isOneToOne: false
            referencedRelation: "ds_ident_quota"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pe22_dispatches_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "price_collection_tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      pe22_task_watch_bindings: {
        Row: {
          context_id: string
          task_id: string
          user_id: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          context_id: string
          task_id: string
          user_id: string
          watch_id: string
        }
        Update: {
          context_id?: string
          task_id?: string
          user_id?: string
          watch_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pe22_task_watch_bindings_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "price_collection_tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      pe33_budget: {
        Row: {
          cap: number
          committed: number
          enabled: boolean
          id: number
        }
        ComputedFields: never
        Insert: {
          cap: number
          committed?: number
          enabled?: boolean
          id: number
        }
        Update: {
          cap?: number
          committed?: number
          enabled?: boolean
          id?: number
        }
        Relationships: []
      }
      pe33_ledger: {
        Row: {
          actual_cad: number | null
          attempt: number
          rate: number
          reserved_cad: number
          state: string
          task_id: string
        }
        ComputedFields: never
        Insert: {
          actual_cad?: number | null
          attempt: number
          rate: number
          reserved_cad: number
          state: string
          task_id: string
        }
        Update: {
          actual_cad?: number | null
          attempt?: number
          rate?: number
          reserved_cad?: number
          state?: string
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pe33_ledger_task_id_attempt_fkey"
            columns: ["task_id", "attempt"]
            isOneToOne: true
            referencedRelation: "pe22_dispatches"
            referencedColumns: ["task_id", "attempt"]
          },
        ]
      }
      pe33_rates: {
        Row: {
          cad_per_credit: number
          provider: string
        }
        ComputedFields: never
        Insert: {
          cad_per_credit: number
          provider: string
        }
        Update: {
          cad_per_credit?: number
          provider?: string
        }
        Relationships: []
      }
      pe36_reconciliation: {
        Row: {
          actual_cad: number
          attempt: number
          charged_credits: number
          evidence_ref: string
          reconciled_at: string
          task_id: string
        }
        ComputedFields: never
        Insert: {
          actual_cad: number
          attempt: number
          charged_credits: number
          evidence_ref: string
          reconciled_at?: string
          task_id: string
        }
        Update: {
          actual_cad?: number
          attempt?: number
          charged_credits?: number
          evidence_ref?: string
          reconciled_at?: string
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pe36_reconciliation_task_id_attempt_fkey"
            columns: ["task_id", "attempt"]
            isOneToOne: true
            referencedRelation: "pe33_ledger"
            referencedColumns: ["task_id", "attempt"]
          },
        ]
      }
      pe364_dirty: {
        Row: {
          decision: Json | null
          dirty: boolean
          due_at: string
          revision: number
          updated_at: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          decision?: Json | null
          dirty?: boolean
          due_at?: string
          revision: number
          updated_at?: string
          watch_id: string
        }
        Update: {
          decision?: Json | null
          dirty?: boolean
          due_at?: string
          revision?: number
          updated_at?: string
          watch_id?: string
        }
        Relationships: []
      }
      pe371_refund_reconciliation: {
        Row: {
          evidence_ref: string
          fingerprint: NonNullable<Json>
          id: number
          overlap_cents: number
          recorded_at: string
          recorded_by: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          evidence_ref: string
          fingerprint: NonNullable<Json>
          id?: never
          overlap_cents: number
          recorded_at?: string
          recorded_by?: string
          watch_id: string
        }
        Update: {
          evidence_ref?: string
          fingerprint?: NonNullable<Json>
          id?: never
          overlap_cents?: number
          recorded_at?: string
          recorded_by?: string
          watch_id?: string
        }
        Relationships: []
      }
      policies: {
        Row: {
          automatic_eligibility_enabled: boolean
          country: string
          created_at: string
          currency: string
          data: NonNullable<Json>
          external_id: string
          id: string
          is_active: boolean
          merchant_id: string
          policy_status: string
          review_date: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          automatic_eligibility_enabled?: boolean
          country: string
          created_at?: string
          currency: string
          data: NonNullable<Json>
          external_id: string
          id?: string
          is_active?: boolean
          merchant_id: string
          policy_status: string
          review_date?: string | null
          version?: number
        }
        Update: {
          automatic_eligibility_enabled?: boolean
          country?: string
          created_at?: string
          currency?: string
          data?: NonNullable<Json>
          external_id?: string
          id?: string
          is_active?: boolean
          merchant_id?: string
          policy_status?: string
          review_date?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "policies_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      policy_imports: {
        Row: {
          country: string | null
          created_at: string
          id: string
          library_version: string | null
          payload: NonNullable<Json>
          report: Json | null
          status: string
        }
        ComputedFields: never
        Insert: {
          country?: string | null
          created_at?: string
          id?: string
          library_version?: string | null
          payload: NonNullable<Json>
          report?: Json | null
          status?: string
        }
        Update: {
          country?: string | null
          created_at?: string
          id?: string
          library_version?: string | null
          payload?: NonNullable<Json>
          report?: Json | null
          status?: string
        }
        Relationships: []
      }
      price_collection_tasks: {
        Row: {
          attempts: number
          budget_key: string
          collection_key: string
          completed_at: string | null
          cost: number
          created_at: string
          credits_spent: number | null
          cycle: string
          duration_ms: number | null
          gtin: string
          id: string
          indicative: boolean
          item_id: string
          last_error: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          merchant: string
          outcome: string | null
          provider: string
          result: Json | null
          run_after: string
          scope: string
          status: string
          store: string | null
          updated_at: string
          watch_count: number
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          budget_key: string
          collection_key: string
          completed_at?: string | null
          cost?: number
          created_at?: string
          credits_spent?: number | null
          cycle: string
          duration_ms?: number | null
          gtin: string
          id?: string
          indicative?: boolean
          item_id: string
          last_error?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          merchant: string
          outcome?: string | null
          provider: string
          result?: Json | null
          run_after?: string
          scope?: string
          status?: string
          store?: string | null
          updated_at?: string
          watch_count?: number
        }
        Update: {
          attempts?: number
          budget_key?: string
          collection_key?: string
          completed_at?: string | null
          cost?: number
          created_at?: string
          credits_spent?: number | null
          cycle?: string
          duration_ms?: number | null
          gtin?: string
          id?: string
          indicative?: boolean
          item_id?: string
          last_error?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          merchant?: string
          outcome?: string | null
          provider?: string
          result?: Json | null
          run_after?: string
          scope?: string
          status?: string
          store?: string | null
          updated_at?: string
          watch_count?: number
        }
        Relationships: []
      }
      price_contexts: {
        Row: {
          channel: string
          context_key: string
          country: string
          created_at: string
          currency: string
          id: string
          is_complete: boolean
          merchant_id: string
          product_id: string
          seller: string
          variant_key: string
          zone_key: string
        }
        ComputedFields: never
        Insert: {
          channel?: string
          context_key: string
          country: string
          created_at?: string
          currency: string
          id?: string
          is_complete?: boolean
          merchant_id: string
          product_id: string
          seller?: string
          variant_key?: string
          zone_key?: string
        }
        Update: {
          channel?: string
          context_key?: string
          country?: string
          created_at?: string
          currency?: string
          id?: string
          is_complete?: boolean
          merchant_id?: string
          product_id?: string
          seller?: string
          variant_key?: string
          zone_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "price_contexts_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_contexts_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      price_observations: {
        Row: {
          created_at: string
          currency: string
          evidence: Json | null
          id: string
          identity_confirmed: boolean
          kind: string
          license: string
          merchant_id: string
          observation_key: string
          observed_on: string
          price_context_id: string | null
          product_alias_id: string | null
          reliability: string
          source: string
          unit_price: number
          usage_rights: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency: string
          evidence?: Json | null
          id?: string
          identity_confirmed?: boolean
          kind: string
          license?: string
          merchant_id: string
          observation_key: string
          observed_on: string
          price_context_id?: string | null
          product_alias_id?: string | null
          reliability?: string
          source: string
          unit_price: number
          usage_rights?: string
        }
        Update: {
          created_at?: string
          currency?: string
          evidence?: Json | null
          id?: string
          identity_confirmed?: boolean
          kind?: string
          license?: string
          merchant_id?: string
          observation_key?: string
          observed_on?: string
          price_context_id?: string | null
          product_alias_id?: string | null
          reliability?: string
          source?: string
          unit_price?: number
          usage_rights?: string
        }
        Relationships: [
          {
            foreignKeyName: "price_observations_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_observations_price_context_id_fkey"
            columns: ["price_context_id"]
            isOneToOne: false
            referencedRelation: "price_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_observations_product_alias_id_fkey"
            columns: ["product_alias_id"]
            isOneToOne: false
            referencedRelation: "product_aliases"
            referencedColumns: ["id"]
          },
        ]
      }
      price_signals: {
        Row: {
          created_at: string
          difference: number
          id: string
          nature: string
          observation_id: string
          observed_unit_price: number
          paid_unit_price: number
          price_context_id: string
          status: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          difference: number
          id?: string
          nature?: string
          observation_id: string
          observed_unit_price: number
          paid_unit_price: number
          price_context_id: string
          status?: string
          watch_id: string
        }
        Update: {
          created_at?: string
          difference?: number
          id?: string
          nature?: string
          observation_id?: string
          observed_unit_price?: number
          paid_unit_price?: number
          price_context_id?: string
          status?: string
          watch_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "price_signals_observation_id_fkey"
            columns: ["observation_id"]
            isOneToOne: false
            referencedRelation: "price_observations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_signals_price_context_id_fkey"
            columns: ["price_context_id"]
            isOneToOne: false
            referencedRelation: "price_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_signals_watch_id_fkey"
            columns: ["watch_id"]
            isOneToOne: false
            referencedRelation: "price_watches"
            referencedColumns: ["id"]
          },
        ]
      }
      price_verifications: {
        Row: {
          checks: NonNullable<Json>
          evidence: NonNullable<Json>
          id: string
          observation_id: string
          passed: boolean
          price_context_id: string | null
          verified_at: string
          verified_unit_price: number | null
        }
        ComputedFields: never
        Insert: {
          checks?: NonNullable<Json>
          evidence?: NonNullable<Json>
          id?: string
          observation_id: string
          passed: boolean
          price_context_id?: string | null
          verified_at?: string
          verified_unit_price?: number | null
        }
        Update: {
          checks?: NonNullable<Json>
          evidence?: NonNullable<Json>
          id?: string
          observation_id?: string
          passed?: boolean
          price_context_id?: string | null
          verified_at?: string
          verified_unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "price_verifications_observation_id_fkey"
            columns: ["observation_id"]
            isOneToOne: true
            referencedRelation: "price_observations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_verifications_price_context_id_fkey"
            columns: ["price_context_id"]
            isOneToOne: false
            referencedRelation: "price_contexts"
            referencedColumns: ["id"]
          },
        ]
      }
      price_watches: {
        Row: {
          created_at: string
          id: string
          identity_confirmed: boolean
          paid_unit_price: number
          price_context_id: string | null
          product_alias_id: string | null
          purchase_date: string
          receipt_id: string
          receipt_item_id: string
          status: string
          user_id: string
          watch_key: string
          watch_until: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          identity_confirmed?: boolean
          paid_unit_price: number
          price_context_id?: string | null
          product_alias_id?: string | null
          purchase_date: string
          receipt_id: string
          receipt_item_id: string
          status?: string
          user_id: string
          watch_key: string
          watch_until: string
        }
        Update: {
          created_at?: string
          id?: string
          identity_confirmed?: boolean
          paid_unit_price?: number
          price_context_id?: string | null
          product_alias_id?: string | null
          purchase_date?: string
          receipt_id?: string
          receipt_item_id?: string
          status?: string
          user_id?: string
          watch_key?: string
          watch_until?: string
        }
        Relationships: [
          {
            foreignKeyName: "price_watches_price_context_id_fkey"
            columns: ["price_context_id"]
            isOneToOne: false
            referencedRelation: "price_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_watches_product_alias_id_fkey"
            columns: ["product_alias_id"]
            isOneToOne: false
            referencedRelation: "product_aliases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_watches_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "receipts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_watches_receipt_item_id_fkey"
            columns: ["receipt_item_id"]
            isOneToOne: false
            referencedRelation: "receipt_items"
            referencedColumns: ["id"]
          },
        ]
      }
      product_aliases: {
        Row: {
          code_kind: string
          created_at: string
          descriptions: string[]
          evidence: NonNullable<Json>
          gtin: string | null
          id: string
          last_used_at: string | null
          merchant_id: string
          origin: string
          product_id: string | null
          receipt_code: string
          source: string | null
          status: string
          times_reused: number
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          code_kind: string
          created_at?: string
          descriptions?: string[]
          evidence?: NonNullable<Json>
          gtin?: string | null
          id?: string
          last_used_at?: string | null
          merchant_id: string
          origin?: string
          product_id?: string | null
          receipt_code: string
          source?: string | null
          status: string
          times_reused?: number
          updated_at?: string
          version?: number
        }
        Update: {
          code_kind?: string
          created_at?: string
          descriptions?: string[]
          evidence?: NonNullable<Json>
          gtin?: string | null
          id?: string
          last_used_at?: string | null
          merchant_id?: string
          origin?: string
          product_id?: string | null
          receipt_code?: string
          source?: string | null
          status?: string
          times_reused?: number
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "product_aliases_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_aliases_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_source_lookups: {
        Row: {
          fetched_at: string
          found: boolean
          gtin: string
          id: string
          license: string | null
          payload: Json | null
          source: string
        }
        ComputedFields: never
        Insert: {
          fetched_at?: string
          found: boolean
          gtin: string
          id?: string
          license?: string | null
          payload?: Json | null
          source: string
        }
        Update: {
          fetched_at?: string
          found?: boolean
          gtin?: string
          id?: string
          license?: string | null
          payload?: Json | null
          source?: string
        }
        Relationships: []
      }
      products: {
        Row: {
          brand: string | null
          categories: string | null
          created_at: string
          data: NonNullable<Json>
          gtin: string
          id: string
          license: string
          license_obligations: string
          name: string | null
          origin: string
          quantity_label: string | null
          source: string
          source_url: string | null
          updated_at: string
          validation_status: string
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          categories?: string | null
          created_at?: string
          data?: NonNullable<Json>
          gtin: string
          id?: string
          license: string
          license_obligations?: string
          name?: string | null
          origin?: string
          quantity_label?: string | null
          source: string
          source_url?: string | null
          updated_at?: string
          validation_status?: string
        }
        Update: {
          brand?: string | null
          categories?: string | null
          created_at?: string
          data?: NonNullable<Json>
          gtin?: string
          id?: string
          license?: string
          license_obligations?: string
          name?: string | null
          origin?: string
          quantity_label?: string | null
          source?: string
          source_url?: string | null
          updated_at?: string
          validation_status?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          country: string
          created_at: string
          currency: string
          display_name: string | null
          id: string
          language: string
          notifications_enabled: boolean
          region: string | null
          timezone: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country?: string
          created_at?: string
          currency?: string
          display_name?: string | null
          id: string
          language?: string
          notifications_enabled?: boolean
          region?: string | null
          timezone?: string
          updated_at?: string
        }
        Update: {
          country?: string
          created_at?: string
          currency?: string
          display_name?: string | null
          id?: string
          language?: string
          notifications_enabled?: boolean
          region?: string | null
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      receipt_analyses: {
        Row: {
          checkpoint: string
          completed_at: string | null
          created_at: string
          extracted: Json | null
          id: string
          is_current: boolean
          last_error: string | null
          metrics: NonNullable<Json>
          model: string | null
          normalized: Json | null
          provider: string | null
          raw_ocr_text: string | null
          receipt_id: string
          reconciliation: Json | null
          started_at: string | null
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          checkpoint?: string
          completed_at?: string | null
          created_at?: string
          extracted?: Json | null
          id?: string
          is_current?: boolean
          last_error?: string | null
          metrics?: NonNullable<Json>
          model?: string | null
          normalized?: Json | null
          provider?: string | null
          raw_ocr_text?: string | null
          receipt_id: string
          reconciliation?: Json | null
          started_at?: string | null
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          checkpoint?: string
          completed_at?: string | null
          created_at?: string
          extracted?: Json | null
          id?: string
          is_current?: boolean
          last_error?: string | null
          metrics?: NonNullable<Json>
          model?: string | null
          normalized?: Json | null
          provider?: string | null
          raw_ocr_text?: string | null
          receipt_id?: string
          reconciliation?: Json | null
          started_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "receipt_analyses_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "receipts"
            referencedColumns: ["id"]
          },
        ]
      }
      receipt_items: {
        Row: {
          analysis_id: string
          corrected_at: string | null
          created_at: string
          ean: string | null
          extraction_issues: NonNullable<Json>
          id: string
          identification: Json | null
          identification_status: string
          line_kind: string
          line_number: number
          merchant_reference: string | null
          normalized_description: string
          original_values: Json | null
          price_context_id: string | null
          product_alias_id: string | null
          product_id: string | null
          quantity: number | null
          raw_description: string
          receipt_id: string
          sku: string | null
          status: string
          total_price: number | null
          unit_price: number | null
          upc: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          analysis_id: string
          corrected_at?: string | null
          created_at?: string
          ean?: string | null
          extraction_issues?: NonNullable<Json>
          id?: string
          identification?: Json | null
          identification_status?: string
          line_kind: string
          line_number: number
          merchant_reference?: string | null
          normalized_description: string
          original_values?: Json | null
          price_context_id?: string | null
          product_alias_id?: string | null
          product_id?: string | null
          quantity?: number | null
          raw_description: string
          receipt_id: string
          sku?: string | null
          status?: string
          total_price?: number | null
          unit_price?: number | null
          upc?: string | null
          user_id: string
        }
        Update: {
          analysis_id?: string
          corrected_at?: string | null
          created_at?: string
          ean?: string | null
          extraction_issues?: NonNullable<Json>
          id?: string
          identification?: Json | null
          identification_status?: string
          line_kind?: string
          line_number?: number
          merchant_reference?: string | null
          normalized_description?: string
          original_values?: Json | null
          price_context_id?: string | null
          product_alias_id?: string | null
          product_id?: string | null
          quantity?: number | null
          raw_description?: string
          receipt_id?: string
          sku?: string | null
          status?: string
          total_price?: number | null
          unit_price?: number | null
          upc?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "receipt_items_analysis_id_fkey"
            columns: ["analysis_id"]
            isOneToOne: false
            referencedRelation: "receipt_analyses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_items_price_context_id_fkey"
            columns: ["price_context_id"]
            isOneToOne: false
            referencedRelation: "price_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_items_product_alias_id_fkey"
            columns: ["product_alias_id"]
            isOneToOne: false
            referencedRelation: "product_aliases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "receipts"
            referencedColumns: ["id"]
          },
        ]
      }
      receipt_knowledge: {
        Row: {
          content: NonNullable<Json>
          country: string | null
          created_at: string
          id: string
          knowledge_type: string
          last_used_at: string | null
          scope_key: string
          times_reused: number
          updated_at: string
          validation_status: string
          version: number
        }
        ComputedFields: never
        Insert: {
          content: NonNullable<Json>
          country?: string | null
          created_at?: string
          id?: string
          knowledge_type: string
          last_used_at?: string | null
          scope_key: string
          times_reused?: number
          updated_at?: string
          validation_status?: string
          version?: number
        }
        Update: {
          content?: NonNullable<Json>
          country?: string | null
          created_at?: string
          id?: string
          knowledge_type?: string
          last_used_at?: string | null
          scope_key?: string
          times_reused?: number
          updated_at?: string
          validation_status?: string
          version?: number
        }
        Relationships: []
      }
      receipts: {
        Row: {
          analysis_version: number
          business_fingerprint: string | null
          corrected_at: string | null
          created_at: string
          currency: string
          duplicate_of_id: string | null
          duplicate_reasons: NonNullable<Json>
          duplicate_status: string
          file_hash: string
          file_size: number
          id: string
          merchant_id: string | null
          mime_type: string
          normalized_data: Json | null
          ocr_completed_at: string | null
          original_purchase_date: string | null
          purchase_date: string | null
          source: string
          status: string
          storage_path: string
          total_amount: number | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          analysis_version?: number
          business_fingerprint?: string | null
          corrected_at?: string | null
          created_at?: string
          currency?: string
          duplicate_of_id?: string | null
          duplicate_reasons?: NonNullable<Json>
          duplicate_status?: string
          file_hash: string
          file_size: number
          id?: string
          merchant_id?: string | null
          mime_type: string
          normalized_data?: Json | null
          ocr_completed_at?: string | null
          original_purchase_date?: string | null
          purchase_date?: string | null
          source?: string
          status?: string
          storage_path: string
          total_amount?: number | null
          user_id: string
        }
        Update: {
          analysis_version?: number
          business_fingerprint?: string | null
          corrected_at?: string | null
          created_at?: string
          currency?: string
          duplicate_of_id?: string | null
          duplicate_reasons?: NonNullable<Json>
          duplicate_status?: string
          file_hash?: string
          file_size?: number
          id?: string
          merchant_id?: string | null
          mime_type?: string
          normalized_data?: Json | null
          ocr_completed_at?: string | null
          original_purchase_date?: string | null
          purchase_date?: string | null
          source?: string
          status?: string
          storage_path?: string
          total_amount?: number | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "receipts_duplicate_of_id_fkey"
            columns: ["duplicate_of_id"]
            isOneToOne: false
            referencedRelation: "receipts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipts_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      refund_claims: {
        Row: {
          assessment_id: string
          claimed_amount: number
          created_at: string
          currency: string
          history: NonNullable<Json>
          id: string
          merchant_id: string
          refusal_reason: string | null
          status: string
          updated_at: string
          user_id: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          assessment_id: string
          claimed_amount: number
          created_at?: string
          currency?: string
          history?: NonNullable<Json>
          id?: string
          merchant_id: string
          refusal_reason?: string | null
          status?: string
          updated_at?: string
          user_id: string
          watch_id: string
        }
        Update: {
          assessment_id?: string
          claimed_amount?: number
          created_at?: string
          currency?: string
          history?: NonNullable<Json>
          id?: string
          merchant_id?: string
          refusal_reason?: string | null
          status?: string
          updated_at?: string
          user_id?: string
          watch_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "refund_claims_assessment_id_fkey"
            columns: ["assessment_id"]
            isOneToOne: false
            referencedRelation: "eligibility_assessments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refund_claims_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refund_claims_watch_id_fkey"
            columns: ["watch_id"]
            isOneToOne: true
            referencedRelation: "price_watches"
            referencedColumns: ["id"]
          },
        ]
      }
      refund_opportunities: {
        Row: {
          claim_deadline: string
          currency: string
          detected_at: string
          evidence: NonNullable<Json>
          history: NonNullable<Json>
          id: string
          merchant_id: string | null
          observed_unit_price: number
          paid_unit_price: number
          policy_id: string | null
          potential_amount: number
          quantity: number | null
          reasons: NonNullable<Json>
          receipt_id: string
          receipt_item_id: string
          received_amount: number | null
          received_at: string | null
          status: string
          updated_at: string
          user_id: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          claim_deadline: string
          currency: string
          detected_at?: string
          evidence?: NonNullable<Json>
          history?: NonNullable<Json>
          id?: string
          merchant_id?: string | null
          observed_unit_price: number
          paid_unit_price: number
          policy_id?: string | null
          potential_amount: number
          quantity?: number | null
          reasons?: NonNullable<Json>
          receipt_id: string
          receipt_item_id: string
          received_amount?: number | null
          received_at?: string | null
          status?: string
          updated_at?: string
          user_id: string
          watch_id: string
        }
        Update: {
          claim_deadline?: string
          currency?: string
          detected_at?: string
          evidence?: NonNullable<Json>
          history?: NonNullable<Json>
          id?: string
          merchant_id?: string | null
          observed_unit_price?: number
          paid_unit_price?: number
          policy_id?: string | null
          potential_amount?: number
          quantity?: number | null
          reasons?: NonNullable<Json>
          receipt_id?: string
          receipt_item_id?: string
          received_amount?: number | null
          received_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string
          watch_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "refund_opportunities_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refund_opportunities_policy_id_fkey"
            columns: ["policy_id"]
            isOneToOne: false
            referencedRelation: "policies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refund_opportunities_watch_id_fkey"
            columns: ["watch_id"]
            isOneToOne: true
            referencedRelation: "price_watches"
            referencedColumns: ["id"]
          },
        ]
      }
      refund_payments: {
        Row: {
          amount: number
          claim_id: string
          confirmed_at: string
          id: string
          paid_by: string
          payment_ref: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          claim_id: string
          confirmed_at?: string
          id?: string
          paid_by?: string
          payment_ref: string
          user_id: string
        }
        Update: {
          amount?: number
          claim_id?: string
          confirmed_at?: string
          id?: string
          paid_by?: string
          payment_ref?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "refund_payments_claim_id_fkey"
            columns: ["claim_id"]
            isOneToOne: false
            referencedRelation: "refund_claims"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      watch_observation_links: {
        Row: {
          basis: NonNullable<Json>
          linked_at: string
          match_id: string
          observation_channel: string
          observation_context_id: string
          policy_id: string | null
          purchase_channel: string
          watch_id: string
        }
        ComputedFields: never
        Insert: {
          basis: NonNullable<Json>
          linked_at?: string
          match_id: string
          observation_channel: string
          observation_context_id: string
          policy_id?: string | null
          purchase_channel: string
          watch_id: string
        }
        Update: {
          basis?: NonNullable<Json>
          linked_at?: string
          match_id?: string
          observation_channel?: string
          observation_context_id?: string
          policy_id?: string | null
          purchase_channel?: string
          watch_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "watch_observation_links_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "merchant_product_matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "watch_observation_links_observation_context_id_fkey"
            columns: ["observation_context_id"]
            isOneToOne: false
            referencedRelation: "price_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "watch_observation_links_policy_id_fkey"
            columns: ["policy_id"]
            isOneToOne: false
            referencedRelation: "policies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "watch_observation_links_watch_id_fkey"
            columns: ["watch_id"]
            isOneToOne: true
            referencedRelation: "price_watches"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      ds_x1_record_payment: {
        Args: { p_claim: string; p_reference: string; p_amount: number }
        Returns: Json
      }
      ds_x1_declare_refund: {
        Args: { p_id: string; p_user: string; p_amount: number; p_correct: boolean }
        Returns: Json
      }
      acquire_receipt_worker: {
        Args: { p_lease_seconds: number; p_worker: string }
        Returns: boolean
      }
      authorize_monitoring_pilot: {
        Args: { p_user_id: string; p_watch_id: string }
        Returns: Json
      }
      claim_price_collection_tasks: {
        Args: {
          p_budget_key: string
          p_cycle: string
          p_lease_seconds?: number
          p_limit?: number
          p_provider: string
          p_worker: string
        }
        Returns: {
          attempts: number
          budget_key: string
          collection_key: string
          completed_at: string | null
          cost: number
          created_at: string
          credits_spent: number | null
          cycle: string
          duration_ms: number | null
          gtin: string
          id: string
          indicative: boolean
          item_id: string
          last_error: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          merchant: string
          outcome: string | null
          provider: string
          result: Json | null
          run_after: string
          scope: string
          status: string
          store: string | null
          updated_at: string
          watch_count: number
        }[]
        SetofOptions: {
          from: "*"
          to: "price_collection_tasks"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_price_jobs: {
        Args: {
          p_batch_size: number
          p_lease_seconds: number
          p_worker: string
        }
        Returns: {
          attempts: number
          checkpoint: string
          completed_at: string | null
          created_at: string
          deadline_at: string
          id: string
          idempotency_key: string | null
          kind: string
          last_error: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          metrics: NonNullable<Json>
          next_action: string | null
          priority: number
          receipt_id: string | null
          run_after: string
          started_at: string | null
          status: string
          updated_at: string
          user_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_receipt_jobs: {
        Args: {
          p_batch_size: number
          p_lease_seconds: number
          p_worker: string
        }
        Returns: {
          attempts: number
          checkpoint: string
          completed_at: string | null
          created_at: string
          deadline_at: string
          id: string
          idempotency_key: string | null
          kind: string
          last_error: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          metrics: NonNullable<Json>
          next_action: string | null
          priority: number
          receipt_id: string | null
          run_after: string
          started_at: string | null
          status: string
          updated_at: string
          user_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      collection_cycle_status: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      collection_wake: { Args: { p_kind: string }; Returns: number }
      dealscan_pe_admission_snapshot: {
        Args: { p_user_id: string }
        Returns: Json
      }
      dealscan_pe_budget_snapshot: {
        Args: { p_user_id: string }
        Returns: {
          cap_microcad: number
          used_microcad: number
          watch_id: string
        }[]
      }
      ds_collection_reserved: { Args: { p_quota: string }; Returns: number }
      ds_ident_auto_grant: {
        Args: { p_expected: string; p_item: string; p_store: string }
        Returns: string
      }
      ds_ident_claim_dispatch: { Args: { p_attempt: string }; Returns: boolean }
      ds_ident_close_grant: { Args: { p_item: string }; Returns: boolean }
      ds_ident_exhaust: { Args: { p_attempt: string }; Returns: boolean }
      ds_ident_pilot_binding: { Args: { p_item: string }; Returns: Json }
      ds_ident_reconcile: {
        Args: {
          p_attempt: string
          p_evidence: Json
          p_used_before: number
          p_used_now: number
        }
        Returns: string
      }
      ds_ident_reserve: {
        Args: { p_grant: string; p_operation: string; p_user: string }
        Returns: string
      }
      ds_ident_reserve_bound: {
        Args: {
          p_grant: string
          p_gtin: string
          p_item: string
          p_operation: string
          p_store: string
          p_user: string
        }
        Returns: {
          id: string
          max_credits: number
        }[]
      }
      ds_ident_reserve_quota: {
        Args: { p_grant: string; p_operation: string; p_user: string }
        Returns: string
      }
      ds_ident_reserve_quota_before_collection: {
        Args: { p_grant: string; p_operation: string; p_user: string }
        Returns: string
      }
      ds_ident_save_result: {
        Args: { p_attempt: string; p_result: Json }
        Returns: boolean
      }
      ds_ident_settle: {
        Args: { p_actual: number; p_attempt: string; p_uncertain: boolean }
        Returns: boolean
      }
      ds_ident_settle_quota: {
        Args: { p_attempt: string; p_credits: number; p_uncertain: boolean }
        Returns: boolean
      }
      ds_match_reading: {
        Args: {
          p_attempt: number
          p_confirmed: boolean
          p_reasons: Json
          p_task: string
        }
        Returns: string
      }
      ds_match_requalify_open: {
        Args: { p_item: string; p_store: string }
        Returns: string
      }
      ds_match_requalify_settle: { Args: { p_item: string }; Returns: string }
      ds_walmart_prepare: {
        Args: { p_remaining: number; p_started: string; p_worker: string }
        Returns: Json
      }
      ds_walmart_publish: {
        Args: {
          p_attempt: number
          p_context: string
          p_proof: Json
          p_task: string
        }
        Returns: Json
      }
      ds_watch_observation_context: {
        Args: { p_watch: string }
        Returns: string
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      launch_open_opportunity: {
        Args: { p_observation: string; p_watch: string }
        Returns: string
      }
      launch_pilot_tick: { Args: Record<PropertyKey, never>; Returns: Json }
      launch_publish_reviewed: {
        Args: {
          p_attempt: number
          p_context: string
          p_proof: Json
          p_task: string
        }
        Returns: string
      }
      monitoring_authorized_plan: {
        Args: { p_user_id: string }
        Returns: {
          context_id: string
          deadline: string
          watch_id: string
        }[]
      }
      monitoring_eligible_candidates: {
        Args: { p_user_id: string }
        Returns: {
          context_id: string
          deadline: string
          item_id: string
          receipt_id: string
          watch_id: string
          watch_key: string
        }[]
      }
      monitoring_pilot_state: {
        Args: { p_receipt_id: string; p_user_id: string }
        Returns: Json
      }
      monitoring_pilot_state_v12: {
        Args: { p_receipt_id: string; p_user_id: string }
        Returns: Json
      }
      ocr_expense_month_summary: { Args: { p_month: string }; Returns: Json }
      ocr_reservation_budget_status: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      pe22_dispatch: {
        Args: { p_attempt: number; p_task: string; p_worker: string }
        Returns: boolean
      }
      pe22_dispatch_before_shared_quota: {
        Args: { p_attempt: number; p_task: string; p_worker: string }
        Returns: boolean
      }
      pe22_dispatch_v3: {
        Args: { p_attempt: number; p_task: string; p_worker: string }
        Returns: boolean
      }
      pe22_settle: {
        Args: {
          p_attempt: number
          p_charged: number
          p_known: boolean
          p_task: string
          p_worker: string
        }
        Returns: boolean
      }
      pe22_task_authorized: { Args: { p_task: string }; Returns: boolean }
      pe23_balance_snapshot: {
        Args: { p_credits: number; p_provider: string; p_started: string }
        Returns: boolean
      }
      pe23_cancel_unsent: {
        Args: { p_attempt: number; p_task: string; p_worker: string }
        Returns: boolean
      }
      pe23_cost_summary: {
        Args: Record<PropertyKey, never>
        Returns: {
          attempts: number
          charged: number
          provider: string
          reserved: number
          state: string
        }[]
      }
      pe23_plan: {
        Args: { p_cycle: string; p_dry_run?: boolean }
        Returns: Json
      }
      pe33_dispatch_inner: {
        Args: { p_attempt: number; p_task: string; p_worker: string }
        Returns: boolean
      }
      pe33_settle_inner: {
        Args: {
          p_attempt: number
          p_charged: number
          p_known: boolean
          p_task: string
          p_worker: string
        }
        Returns: boolean
      }
      pe36_reconcile: {
        Args: {
          p_attempt: number
          p_charged: number
          p_evidence: string
          p_task: string
        }
        Returns: boolean
      }
      pe364_batch: {
        Args: { p_limit?: number }
        Returns: {
          revision: string
          watch_id: string
        }[]
      }
      pe364_mark: { Args: { p_id: string }; Returns: undefined }
      pe364_save: {
        Args: {
          p_decision: Json
          p_due: string
          p_id: string
          p_revision: string
        }
        Returns: boolean
      }
      pe37_watch_facts: { Args: { p_id: string }; Returns: Json }
      pe371_prior_refunds: { Args: { p_watch: string }; Returns: number }
      pe371_reconcile: {
        Args: {
          p_evidence_ref: string
          p_expected: Json
          p_overlap_cents: number
          p_watch: string
        }
        Returns: undefined
      }
      pe371_refund_rows: {
        Args: { p_user: string; p_watch?: string }
        Returns: {
          claim_status: string
          claimed_cents: number
          declared_cents: number
          fiche_status: string
          fingerprint: Json
          needs_review: boolean
          overlap_cents: number
          paid_cents: number
          potential_cents: number
          watch_id: string
        }[]
      }
      pe371_wallet: { Args: { p_user: string }; Returns: Json }
      pe38_activate_watch: {
        Args: { p_user: string; p_watch: string }
        Returns: boolean
      }
      plan_price_watch: { Args: { p_cycle?: string }; Returns: Json }
      price_radar_context: {
        Args: { p_context: string; p_cycle?: string }
        Returns: number
      }
      price_watch_deadline: {
        Args: { p_channel: string; p_merchant: string; p_purchase: string }
        Returns: string
      }
      receipt_session_active: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      reserve_monitoring_selection: {
        Args: { p_user_id: string; p_watch_ids: string[] }
        Returns: Json
      }
      reserve_receipt_ocr_call: {
        Args: { p_analysis: string; p_job: string; p_worker: string }
        Returns: boolean
      }
      revoke_monitoring_pilot: {
        Args: { p_user_id: string; p_watch_id: string }
        Returns: Json
      }
      schedule_collection_wake: {
        Args: { p_delay_seconds?: number }
        Returns: string
      }
      wake_bluecart_pilot: { Args: Record<PropertyKey, never>; Returns: number }
      wake_ident: { Args: Record<PropertyKey, never>; Returns: number }
      wake_launch_collection: { Args: { p_origin: string }; Returns: number }
      wake_receipt_worker: { Args: Record<PropertyKey, never>; Returns: number }
    }
    Enums: {
      app_role: "admin" | "user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const
