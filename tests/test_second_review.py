"""Stops said aloud, half bookings, bad edits, saved state."""
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from test_edge_cases import BadSettingsTest, run_hours
from test_vault import CONFIG, local, make_lead

from mainframe import booking, daily_check, engine, guards, store
from mainframe.channels import MockWorld


def one_tick(outcome, lead=None, world=None):
    world = world or MockWorld({"L1": [outcome]})
    leads, events = engine.run_tick([lead or make_lead()], local(0, 9), CONFIG, world)
    return leads[0], events, world


class SpokenStopTest(unittest.TestCase):
    def test_stop_said_aloud_beats_screening(self):
        for heard in ("heard:Who is calling? Stop calling me.", "heard:stop calling me",
                      "heard:Never ring here again"):
            lead, _, world = one_tick(heard)
            self.assertEqual(lead.status, "opted_out", heard)
            self.assertTrue(world.suppressed)

    def test_more_stop_phrases(self):
        for text in ("Stop please", "Don‘t text me", "never contact me", "stop ringing me"):
            self.assertTrue(guards.is_opt_out(text), text)

    def test_a_broken_do_not_contact_list_never_loses_the_stop(self):
        class BrokenList(MockWorld):
            def suppress(self, keys):
                raise OSError("disk full")

        lead, events, _ = one_tick("opt_out", world=BrokenList({"L1": ["opt_out"]}))
        self.assertEqual(lead.status, "opted_out")
        self.assertIn("suppress_failed", [e.kind for e in events])

    def test_a_stop_that_arrives_later_is_received(self):
        world = MockWorld({})
        lead, _ = engine.receive(make_lead(step=2), "STOP", local(1, 3), CONFIG, world)
        self.assertEqual(lead.status, "opted_out")


class PersonTakesOverTest(unittest.TestCase):
    def test_robot_question_is_answered_then_a_person_takes_over(self):
        for outcome in ("reply:is this AI?", "heard:Are you a robot?"):
            lead, _, world = one_tick(outcome)
            self.assertEqual(lead.status, "needs_human", outcome)
            self.assertIn("automated assistant", world.replies[0]["message"])

    def test_typed_not_interested_closes(self):
        lead, _, _ = one_tick("reply:Not interested, thanks")
        self.assertEqual(lead.status, "closed")

    def test_a_known_unfit_lead_is_never_contacted(self):
        world = MockWorld({})
        leads, _ = run_hours([make_lead(fit=False)], world, local(0, 9), 48)
        self.assertEqual(world.sent, [])
        self.assertEqual(leads[0].status, "not_fit")

    def test_unfit_on_the_call_stops_outreach(self):
        lead, _, _ = one_tick("unqualified")
        self.assertEqual(lead.status, "not_fit")


class HalfBookingTest(unittest.TestCase):
    def check(self, world):
        slot = local(1, 10)
        result = booking.book(make_lead(), slot, slot, CONFIG, world, local(0, 9))
        self.assertFalse(result.ok)
        self.assertEqual(world.calendar, {})

    def test_empty_meeting_id(self):
        class NoId(MockWorld):
            def create_meeting(self, lead_id, booking_id):
                return ""

        self.check(NoId())

    def test_record_cannot_be_saved(self):
        class NoSave(MockWorld):
            def save_record(self, lead_id, record):
                raise OSError("disk full")

        self.check(NoSave())

    def test_undo_of_the_meeting_fails_but_the_slot_is_freed(self):
        class Stuck(MockWorld):
            def set_details(self, lead_id, details):
                raise OSError("down")

            def delete_meeting(self, lead_id):
                raise OSError("down")

        self.check(Stuck())

    def test_calendar_saved_a_different_time(self):
        self.check(MockWorld(shift_minutes=60))


class DuplicateTest(unittest.TestCase):
    def test_a_booked_record_beats_a_fresh_copy(self):
        kept, _ = engine.enrol([make_lead(id="NEW"), make_lead(id="OLD", status="booked")])
        self.assertEqual([lead.id for lead in kept], ["OLD"])

    def test_national_and_international_form_match(self):
        a = make_lead(phone="+44 7700 900123", email="")
        b = make_lead(phone="07700 900123", email="")
        self.assertEqual(guards.contact_keys(a, "44"), guards.contact_keys(b, "44"))


class MessageChoiceTest(unittest.TestCase):
    def test_only_the_very_first_contact_uses_the_first_message(self):
        world = MockWorld({})
        run_hours([make_lead()], world, local(0, 9), 3)
        self.assertIn("my call on March 1", world.sent[2]["message"])

    def test_a_bounced_email_is_not_called_the_last_contact(self):
        world = MockWorld({"L1": ["no_answer", "no_answer", "no_reply", "bounce"]})
        run_hours([make_lead()], world, local(0, 9), 24 * 4)
        calls = [m for m in world.sent if m["channel"] == "call"]
        self.assertIn("my text on March 1", calls[2]["message"])


class BadEditTest(unittest.TestCase):
    def test_broken_braces_and_empty_values_are_named(self):
        for text in ("Hi {} STOP", "Hi {first_name STOP", "Hi {surname} STOP"):
            BadSettingsTest.broken(self, "campaigns.json",
                                   lambda d: d["inbound"]["templates"]["text"].update(first=text))
        BadSettingsTest.broken(self, "business.json", lambda d: d.update(meeting_link=None))
        BadSettingsTest.broken(self, "business.json", lambda d: d.update(business_name=""))


class DailyCheckTest(unittest.TestCase):
    def test_an_overdue_step_shows_within_days(self):
        lead = make_lead(enrolled_at=local(0, 9))
        found = daily_check.problems([lead], [], {}, local(3, 9), CONFIG)
        self.assertIn("overdue", " ".join(found))

    def test_an_overdue_no_show_restart_shows(self):
        lead = engine.mark_no_show(make_lead(status="booked"), local(0, 9))
        found = daily_check.problems([lead], [], {}, local(12, 9), CONFIG)
        self.assertIn("overdue", " ".join(found))


class SavedStateTest(unittest.TestCase):
    def test_do_not_contact_and_email_pause_survive_a_restart(self):
        world = MockWorld({"L1": ["opt_out"]})
        leads, events = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        world.email_paused = True
        waiting = engine.mark_no_show(make_lead(id="L2", status="booked"), local(0, 9))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "state.json"
            store.save(path, leads + [waiting], events, world)
            saved_leads, saved_events, saved_world = store.load(path)
        self.assertEqual(saved_world.suppressed, world.suppressed)
        self.assertTrue(saved_world.email_paused)
        self.assertEqual(saved_leads[1].resume_at, waiting.resume_at)
        self.assertEqual(saved_events[0].at, events[0].at)


if __name__ == "__main__":
    unittest.main()
