"""Tests for the ai_template counter in ste-lint.py. Run: python -I test_ste_lint.py"""
import importlib.util, os, unittest

spec = importlib.util.spec_from_file_location("ste_lint", os.path.join(os.path.dirname(os.path.abspath(__file__)), "ste-lint.py"))
ste = importlib.util.module_from_spec(spec); spec.loader.exec_module(ste)


class AiTemplates(unittest.TestCase):
    def hits(self, text):
        return ste.lint(text)["ai_template_hits"]

    def test_each_template_is_found(self):
        cases = {
            "not_x_but_y": "That's not a tool. That's a teammate.",
            "in_a_world_where": "In a world where AI writes code, taste becomes the edge.",
            "most_people_the_few": "Most people scroll. The few who win build every day.",
            "heres_the_truth": "Here's the truth: work beats talent.",
            "already_behind": "If you're not using agents, you're already behind.",
            "meta_commentary": "Let's walk through the setup.",
        }
        for name, text in cases.items():
            with self.subTest(name=name):
                self.assertEqual(self.hits(text).get(name), 1)

    def test_curly_apostrophe(self):
        self.assertEqual(self.hits("It’s not a bug. It’s a feature.").get("not_x_but_y"), 1)

    def test_plain_prose_has_no_hits(self):
        r = ste.lint("The script reads the file. It writes one note per post. Most people on the team use it daily.")
        self.assertEqual(r["ai_template(slop-marker)"], 0)

    def test_templates_stay_out_of_the_total(self):
        plain = ste.lint("The tool works.")["total"]
        self.assertEqual(ste.lint("Here is the truth: the tool works.")["total"], plain)

    def test_strip_quotes_ignores_quoted_examples(self):
        r = ste.lint('Avoid "That\'s not X. That\'s Y." in posts.', strip_quotes=True)
        self.assertEqual(r["ai_template(slop-marker)"], 0)


if __name__ == "__main__":
    unittest.main()
