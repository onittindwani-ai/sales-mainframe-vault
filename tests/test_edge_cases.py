"""The ways real use breaks an outreach system."""
import json
import shutil
import tempfile
import unittest
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

from test_vault import CONFIG, FIXTURES, local, make_lead

from mainframe import booking, daily_check, engine, guards
from mainframe.channels import ChannelError, MockWorld
from mainframe.config import ConfigError, load_config


def run_hours(leads, world, start, hours, config=CONFIG):
    events = []
    for hour in range(hours):
        leads, new = engine.run_tick(leads, start + timedelta(hours=hour), config, world)
        events += new
    return leads, events


class BrokenPhone(MockWorld):
    def send(self, channel, lead_id, message):
        if lead_id == "L2":
            raise ChannelError("provider is down")
        return super().send(channel, lead_id, message)


class SendFailureTest(unittest.TestCase):
    def test_one_failing_lead_does_not_repeat_contact_to_the_others(self):
        world = BrokenPhone()
        other = make_lead(id="L2", phone="+1-555-0102", email="b@example.com")
        leads = [make_lead(), other]
        leads, _ = run_hours(leads, world, local(0, 9), 1)
        self.assertEqual(leads[1].status, "needs_human")
        self.assertEqual(leads[0].step, 1)


class OptOutTest(unittest.TestCase):
    def test_more_ways_to_say_stop(self):
        for text in ("STOPALL", "Cancel", "END", "quit", "Don’t call me", "take me off your list",
                     "quit texting me", "leave me alone"):
            self.assertTrue(guards.is_opt_out(text), text)

    def test_bare_stop_outcome_counts(self):
        world = MockWorld({"L1": ["STOP"]})
        leads, _ = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        self.assertEqual(leads[0].status, "opted_out")

    def test_opt_out_follows_the_person_not_the_record(self):
        world = MockWorld({"L1": ["opt_out"]})
        engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        again = make_lead(id="L7", phone="(555) 0101", email="SAM@example.com ")
        world.sent.clear()
        leads, _ = engine.run_tick([again], local(1, 9), CONFIG, world)
        self.assertEqual(world.sent, [])
        self.assertEqual(leads[0].status, "opted_out")

    def test_no_show_never_restarts_an_opted_out_lead(self):
        lead = engine.mark_no_show(make_lead(status="opted_out"), local(0, 9))
        self.assertEqual(lead.status, "opted_out")

    def test_enrolment_keeps_the_opt_out(self):
        fresh = make_lead(id="NEW")
        old = make_lead(id="OLD", status="opted_out")
        kept, skipped = engine.enrol([fresh, old])
        self.assertEqual([lead.id for lead in kept], ["OLD"])
        self.assertEqual([lead.id for lead in skipped], ["NEW"])


class ReplyTest(unittest.TestCase):
    def test_any_other_reply_goes_to_a_person(self):
        for text in ("wrong number", "who is this", "yes help me book"):
            world = MockWorld({"L1": [f"reply:{text}"]})
            leads, _ = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
            self.assertEqual(leads[0].status, "needs_human", text)

    def test_the_automated_answer_is_actually_said(self):
        for text in ("are you human?", "is this a machine?"):
            world = MockWorld({"L1": [f"reply:{text}"]})
            engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
            self.assertIn("automated assistant", world.replies[0]["message"], text)

    def test_screening_is_recognised_from_what_was_heard(self):
        world = MockWorld({"L1": ["heard:Please record your name and reason for calling"]})
        leads, events = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        self.assertIn("screening_handled", [e.kind for e in events])
        self.assertIn("Example Air Co", world.replies[0]["message"])

    def test_unknown_outcome_goes_to_a_person(self):
        world = MockWorld({"L1": ["something_new"]})
        leads, _ = engine.run_tick([make_lead()], local(0, 9), CONFIG, world)
        self.assertEqual(leads[0].status, "needs_human")


class AllOrNothingTest(unittest.TestCase):
    def test_blank_email_books_nothing(self):
        world = MockWorld({})
        result = booking.book(make_lead(email=""), local(1, 10), local(1, 10), CONFIG, world,
                              local(0, 9))
        self.assertFalse(result.ok)
        self.assertEqual(world.calendar, {})

    def test_any_crash_rolls_back(self):
        class SlowCrm(MockWorld):
            def create_meeting(self, lead_id, booking_id):
                raise TimeoutError("slow")

        world = SlowCrm({})
        result = booking.book(make_lead(), local(1, 10), local(1, 10), CONFIG, world, local(0, 9))
        self.assertFalse(result.ok)
        self.assertEqual(world.calendar, {})

    def test_overlapping_times_are_taken(self):
        world = MockWorld({})
        booking.book(make_lead(), local(1, 10), local(1, 10), CONFIG, world, local(0, 9))
        near = booking.book(make_lead(id="L2"), local(1, 10, 15), local(1, 10, 15), CONFIG, world,
                            local(0, 9))
        self.assertFalse(near.ok)


class EmailTest(unittest.TestCase):
    def test_a_bounced_address_is_not_emailed_again(self):
        world = MockWorld({"L1": ["no_answer", "no_answer", "no_reply", "bounce"]})
        run_hours([make_lead()], world, local(0, 9), 24 * 28)
        self.assertEqual(sum(m["channel"] == "email" for m in world.sent), 1)

    def test_the_engine_pauses_email_on_its_own(self):
        world = MockWorld({})
        world.email_sent, world.email_bounced = 19, 3
        world.outcomes = {"L1": ["no_answer", "no_answer", "no_reply", "bounce"]}
        run_hours([make_lead()], world, local(0, 9), 4)
        self.assertTrue(world.email_paused)


class TimingTest(unittest.TestCase):
    def test_a_late_start_does_not_burst(self):
        world = MockWorld({})
        run_hours([make_lead(enrolled_at=local(-30, 9))], world, local(0, 9), 10)
        calls = sum(m["channel"] == "call" for m in world.sent)
        self.assertEqual(calls, 2)  # 1 call step, dialled twice

    def test_daily_check_notices_a_stopped_engine(self):
        lead = make_lead(enrolled_at=local(0, 9))
        found = daily_check.problems([lead], [], {}, local(30, 9))
        self.assertIn("L1: no attempt", " ".join(found))


class RecordTest(unittest.TestCase):
    def test_none_is_blank(self):
        with self.assertRaises(guards.BlankVariableError):
            guards.render("Hi {first_name}", {"first_name": None})

    def test_no_phone_means_no_call(self):
        world = MockWorld({})
        run_hours([make_lead(phone="")], world, local(0, 9), 1)
        self.assertEqual(world.sent, [])

    def test_rebooking_during_the_quiet_days_stops_the_chase(self):
        lead = engine.mark_no_show(make_lead(status="booked"), local(0, 9))
        lead = engine.mark_rebooked(lead)
        world = MockWorld({})
        run_hours([lead], world, local(10, 9), 24)
        self.assertEqual(world.sent, [])

    def test_a_removed_campaign_does_not_crash(self):
        world = MockWorld({})
        leads, _ = engine.run_tick([make_lead(campaign="gone")], local(0, 9), CONFIG, world)
        self.assertEqual(leads[0].status, "needs_human")


class NoRepeatTest(unittest.TestCase):
    def test_a_whole_cadence_never_sends_the_same_words_twice(self):
        for key in CONFIG.campaigns:
            world = MockWorld({})
            run_hours([make_lead(campaign=key)], world, local(0, 9), 24 * 30)
            dialled_once = [m for i, m in enumerate(world.sent) if i == 0 or m != world.sent[i - 1]]
            texts = [m["message"] for m in dialled_once]
            self.assertEqual(len(texts), len(set(texts)), key)

    def test_a_follow_up_says_what_happened_last(self):
        world = MockWorld({})
        run_hours([make_lead()], world, local(0, 9), 24 * 4)
        second_call = [m for m in world.sent if m["channel"] == "call"][2]
        self.assertIn("my email on March 1", second_call["message"])

    def test_a_follow_up_without_the_last_contact_is_refused(self):
        BadSettingsTest.broken(self, "campaigns.json", lambda d: d["inbound"]["templates"]["text"]
                               .update(follow_up="Hi {first_name}. Reply STOP to stop."))


class BadSettingsTest(unittest.TestCase):
    def broken(self, name, change):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder)
        shutil.copytree(FIXTURES, folder, dirs_exist_ok=True)
        data = json.loads((folder / name).read_text())
        change(data)
        (folder / name).write_text(json.dumps(data))
        with self.assertRaises(ConfigError):
            load_config(folder)

    def test_text_instead_of_a_number(self):
        self.broken("cadences.json", lambda d: d["21-step"][0].update(day="0"))
        self.broken("business.json", lambda d: d["call_window"].update(start_hour="9"))

    def test_missing_setting_is_named_not_crashed(self):
        self.broken("business.json", lambda d: d.pop("timezone"))

    def test_meeting_link_with_an_unknown_blank(self):
        self.broken("business.json", lambda d: d.update(meeting_link="https://x.test/{first_name}"))

    def test_shorter_hours_still_work(self):
        short = replace(CONFIG, window_start=9, window_end=17).validate()
        self.assertFalse(guards.in_call_window(local(0, 8), short))


if __name__ == "__main__":
    unittest.main()
