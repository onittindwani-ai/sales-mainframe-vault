"""Tests for the Sales Mainframe Vault. Run: python3 -m unittest discover -s tests

Each class named BreakLog* proves one entry in docs/BREAK-LOG.md.
"""
import json
import sys
import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mainframe import booking, cadence, daily_check, engine, guards  # noqa: E402
from mainframe.channels import MockWorld  # noqa: E402
from mainframe.config import ConfigError, load_config  # noqa: E402
from mainframe.models import Lead  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "config"
CONFIG = load_config(FIXTURES)
TZ = ZoneInfo(CONFIG.timezone)


def local(day, hour, minute=0):
    """A Monday based moment in the business time zone, returned in UTC."""
    base = datetime(2027, 3, 1, hour, minute, tzinfo=TZ) + timedelta(days=day)
    return base.astimezone(timezone.utc)


def make_lead(**changes):
    lead = Lead(
        id="L1",
        first_name="Sam",
        company="Example Dental",
        phone="+1-555-0101",
        email="sam@example.com",
        campaign="inbound",
        enrolled_at=local(0, 9),
        fit=True,
        email_source="form",
    )
    return replace(lead, **changes)


class CadenceTest(unittest.TestCase):
    def setUp(self):
        self.steps = CONFIG.cadences["21-step"]

    def test_is_21_steps_7_of_each_within_4_weeks(self):
        self.assertEqual(len(self.steps), 21)
        for channel in ("call", "text", "email"):
            self.assertEqual(sum(s.channel == channel for s in self.steps), 7)
        self.assertLess(max(s.day for s in self.steps), 28)
        self.assertEqual([s.day for s in self.steps], sorted(s.day for s in self.steps))

    def test_first_step_is_a_call_on_day_0(self):
        self.assertEqual((self.steps[0].day, self.steps[0].channel), (0, "call"))

    def test_status_is_checked_before_every_step(self):
        for status in ("booked", "opted_out", "not_fit", "needs_human", "completed"):
            lead = make_lead(status=status)
            self.assertIsNone(cadence.next_step(lead, self.steps, local(30, 9)), status)

    def test_step_waits_until_it_is_due(self):
        lead = make_lead(step=3)
        self.assertIsNone(cadence.next_step(lead, self.steps, local(0, 9)))
        self.assertIsNotNone(cadence.next_step(lead, self.steps, local(27, 9)))


class GuardTest(unittest.TestCase):
    def test_every_campaign_template_renders_with_sample_values(self):
        values = guards.template_values(make_lead(last_channel="call", last_contact_at=local(0, 9)), CONFIG)
        for campaign in CONFIG.campaigns.values():
            for text in [t for pair in campaign.templates.values() for t in pair.values()]:
                self.assertNotIn("{", guards.render(text, values))

    def test_opt_out_words(self):
        for text in ("STOP", "please unsubscribe", "Remove me from your list", "do not call me again"):
            self.assertTrue(guards.is_opt_out(text), text)
        self.assertFalse(guards.is_opt_out("I stopped by your website"))


class BreakLogCallScreening(unittest.TestCase):
    def test_screening_is_not_a_person_and_gets_a_reason(self):
        heard = "Hi, record your name and reason for calling and I'll see if they are available."
        self.assertTrue(guards.is_screening(heard))
        self.assertIn(CONFIG.business_name, guards.screening_reply(CONFIG, "your request for a quote"))

    def test_engine_does_not_count_screening_as_a_connect(self):
        world = MockWorld({"L1": ["screening"]})
        leads, events = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        self.assertIn("screening_handled", [e.kind for e in events])
        self.assertNotIn("connected", [e.kind for e in events])


class BreakLogEmailBounces(unittest.TestCase):
    def test_unverified_scraped_address_is_never_emailed(self):
        lead = make_lead(email_source="scraped", email_verified=False)
        self.assertFalse(guards.can_email(lead))
        self.assertTrue(guards.can_email(replace(lead, email_verified=True)))

    def test_high_bounce_rate_pauses_email(self):
        self.assertTrue(daily_check.should_pause_email(sent=40, bounced=4, limit=0.05))
        self.assertFalse(daily_check.should_pause_email(sent=40, bounced=1, limit=0.05))
        self.assertFalse(daily_check.should_pause_email(sent=3, bounced=1, limit=0.05))


class BreakLogEmptyVariable(unittest.TestCase):
    def test_blank_variable_blocks_the_call(self):
        with self.assertRaises(guards.BlankVariableError):
            guards.render("Hi {first_name}", {"first_name": "  "})

    def test_engine_flags_the_lead_instead_of_calling(self):
        world = MockWorld({})
        leads, events = engine.run_tick([make_lead(first_name="")], local(0, 9), CONFIG, world)
        self.assertEqual(leads[0].status, "needs_human")
        self.assertEqual(world.sent, [])


class BreakLogNotAnAI(unittest.TestCase):
    def test_always_says_automated_assistant(self):
        for question in ("Are you a robot?", "is this AI", "Am I talking to a real person?"):
            answer = guards.ai_answer(question, CONFIG)
            self.assertIn("automated assistant", answer)
        self.assertIsNone(guards.ai_answer("What does it cost?", CONFIG))


class BreakLogNightMeetings(unittest.TestCase):
    def test_no_calls_or_texts_outside_8_to_8(self):
        self.assertFalse(guards.in_call_window(local(0, 2), CONFIG))
        self.assertFalse(guards.in_call_window(local(0, 20), CONFIG))
        self.assertTrue(guards.in_call_window(local(0, 8), CONFIG))
        world = MockWorld({})
        engine.run_tick([make_lead(enrolled_at=local(0, 1))], local(0, 2), CONFIG, world)
        self.assertEqual(world.sent, [])

    def test_a_night_slot_cannot_be_booked(self):
        world = MockWorld({})
        result = booking.book(make_lead(), local(1, 2), local(1, 2), CONFIG, world, local(0, 9))
        self.assertFalse(result.ok)
        self.assertEqual(world.calendar, {})


class BreakLogSecondSalesPitch(unittest.TestCase):
    def test_nothing_is_sent_to_a_lead_after_booking(self):
        world = MockWorld({})
        lead = make_lead(status="booked")
        engine.run_tick([lead], local(5, 10), CONFIG, world)
        self.assertEqual(world.sent, [])


class BreakLogTwoCalendars(unittest.TestCase):
    def test_only_one_availability_source_is_allowed(self):
        with self.assertRaises(ConfigError):
            replace(CONFIG, availability_sources=("calendar", "crm")).validate()

    def test_taken_slot_is_refused(self):
        world = MockWorld({})
        slot = local(1, 10)
        first = booking.book(make_lead(), slot, slot, CONFIG, world, local(0, 9))
        second = booking.book(make_lead(id="L2", phone="+1-555-0102", email="b@example.com"),
                              slot, slot, CONFIG, world, local(0, 9))
        self.assertTrue(first.ok)
        self.assertFalse(second.ok)

    def test_daily_check_reports_a_disagreement(self):
        slot = local(1, 10)
        self.assertEqual(daily_check.find_disagreements({slot}, set()), [slot])


class BreakLogWrongTimeInvite(unittest.TestCase):
    def test_invite_must_match_the_time_agreed_on_the_call(self):
        world = MockWorld({})
        result = booking.book(make_lead(), local(1, 10), local(1, 11), CONFIG, world, local(0, 9))
        self.assertFalse(result.ok)
        self.assertEqual(world.calendar, {})
        self.assertIn("agreed", " ".join(result.errors))


class BreakLogDuplicateReminders(unittest.TestCase):
    def test_exactly_one_system_sends_reminders(self):
        for owners in ((), ("crm", "calendar")):
            with self.assertRaises(ConfigError):
                replace(CONFIG, reminder_owners=owners).validate()


class BreakLogSkippedSteps(unittest.TestCase):
    def test_a_good_booking_has_every_step_and_all_4_details(self):
        world = MockWorld({})
        slot = local(1, 10)
        result = booking.book(make_lead(), slot, slot, CONFIG, world, local(0, 9))
        self.assertTrue(result.ok, result.errors)
        self.assertEqual(booking.missing_steps(result.record), [])
        self.assertEqual(set(result.record["details"]),
                         {"appointment_time", "meeting_link", "status", "contact_email"})

    def test_checker_names_each_missing_step(self):
        self.assertEqual(len(booking.missing_steps({})), 6)

    def test_failure_half_way_rolls_back_the_calendar(self):
        world = MockWorld({}, fail_on={"crm_meeting"})
        slot = local(1, 10)
        result = booking.book(make_lead(), slot, slot, CONFIG, world, local(0, 9))
        self.assertFalse(result.ok)
        self.assertEqual(world.calendar, {})


class OutreachTest(unittest.TestCase):
    def test_no_answer_calls_again_straight_away(self):
        world = MockWorld({"L1": ["no_answer", "no_answer"]})
        engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        self.assertEqual([m["channel"] for m in world.sent], ["call", "call"])

    def test_opt_out_stops_every_channel_for_good(self):
        world = MockWorld({"L1": ["opt_out"]})
        leads, _ = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        self.assertEqual(leads[0].status, "opted_out")
        before = len(world.sent)
        engine.run_tick(leads, local(27, 10), CONFIG, world)
        self.assertEqual(len(world.sent), before)

    def test_booking_on_the_call_hands_off_to_the_team(self):
        world = MockWorld({"L1": ["book:1:10"]})
        leads, events = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        self.assertEqual(leads[0].status, "booked")
        self.assertIn("handed_to_sales", [e.kind for e in events])

    def test_unqualified_lead_is_never_offered_a_time(self):
        world = MockWorld({"L1": ["book:1:10"]})
        leads, _ = engine.run_tick([make_lead(fit=False)], local(0, 9), CONFIG, world)
        self.assertEqual(leads[0].status, "not_fit")
        self.assertEqual(world.calendar, {})

    def test_same_person_is_never_enrolled_twice(self):
        kept, skipped = engine.enrol([make_lead(), make_lead(id="L9", campaign="cold_outreach")])
        self.assertEqual([lead.id for lead in kept], ["L1"])
        self.assertEqual([lead.id for lead in skipped], ["L9"])

    def test_no_show_gets_7_quiet_days_then_the_rebook_campaign(self):
        lead = engine.mark_no_show(make_lead(status="booked"), local(2, 10))
        world = MockWorld({})
        leads, _ = engine.run_tick([lead], local(8, 10), CONFIG, world)
        self.assertEqual(world.sent, [])
        leads, _ = engine.run_tick(leads, local(10, 10), CONFIG, world)
        self.assertEqual(leads[0].campaign, "no_show")
        self.assertTrue(world.sent)


class KitContentsTest(unittest.TestCase):
    def test_5_campaigns_each_with_a_playbook(self):
        self.assertEqual(len(CONFIG.campaigns), 5)
        for key in CONFIG.campaigns:
            self.assertTrue((ROOT / "playbooks" / f"{key.replace('_', '-')}.md").exists(), key)

    def test_sample_leads_use_made_up_contact_details_only(self):
        rows = json.loads((ROOT / "data" / "sample_leads.json").read_text())
        self.assertGreaterEqual(len(rows), 20)
        for row in rows:
            self.assertTrue(row["email"].endswith("@example.com"), row["email"])
            self.assertRegex(row["phone"], r"^\+1-555-01\d\d$")
        self.assertEqual({row["campaign"] for row in rows}, set(CONFIG.campaigns))

    def test_your_own_settings_are_valid(self):
        mine = load_config(ROOT / "config")
        values = guards.template_values(make_lead(last_channel="call", last_contact_at=local(0, 9)), mine)
        for campaign in mine.campaigns.values():
            for text in [t for pair in campaign.templates.values() for t in pair.values()]:
                guards.render(text, values)


if __name__ == "__main__":
    unittest.main()
