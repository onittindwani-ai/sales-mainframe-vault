# Pipeline stages (Analytics / General)

The **Pipeline Summary** on the Analytics → General tab shows lead volume by **display stage**. Counts are based on the **leads** table: each lead has a `status` field. The UI maps raw status values to **5 stages** (Replied was removed; leads with “replied” in status are counted as Contacted).

---

## Stages (5)

| Stage              | Meaning |
|--------------------|--------|
| **Appointment Booked** | Lead status contains “booked” (and not “rejected”). |
| **Offer Rejected**    | Lead status contains “rejected”. |
| **Interested**        | Lead status contains “interested”. |
| **Voicemail**         | Lead status contains “voicemail”. |
| **Contacted**         | Default: sequence started, SMS sent, call initiated, or status contains “replied”, etc. |

---

## Where the data comes from

- **Pipeline counts** on Analytics → General come from the RPC **get_all_analytics_data**: it does `SELECT status, COUNT(*) FROM leads WHERE created_at IN range GROUP BY status`, then the frontend maps each raw `status` to one of the **5** display stages and sums counts.
- After running **15_remove_replied_from_pipeline.sql**, the RPC **get_leads_count_by_display_stage** returns only 5 stages; leads whose status contains “replied” are counted as **contacted**.
