import unittest


def valid_quantity(value):
    return type(value) is int and value > 0


class QuantityTests(unittest.TestCase):
    def test_input_validation(self):
        self.assertFalse(valid_quantity(0))
        self.assertFalse(valid_quantity(1.5))
        self.assertTrue(valid_quantity(1))
