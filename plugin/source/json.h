// A small JSON reader and the escaping a writer needs — enough for the wire's messages
// (docs/DESIGN.md §2), with no library. Numbers are doubles; objects keep their order.
#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace suonatore::json {

struct Value
{
	enum class Type { Null, Bool, Number, String, Array, Object };
	Type type = Type::Null;
	bool boolean = false;
	double number = 0;
	std::string string;
	std::vector<Value> array;
	std::vector<std::pair<std::string, Value>> object;

	bool isNull () const { return type == Type::Null; }
	bool isNumber () const { return type == Type::Number; }
	bool isString () const { return type == Type::String; }
	bool isArray () const { return type == Type::Array; }
	bool isObject () const { return type == Type::Object; }
	bool isBool () const { return type == Type::Bool; }

	/** The member of that name, or a null value. */
	const Value& operator[] (std::string_view key) const
	{
		static const Value none;
		if (type == Type::Object)
			for (auto& [k, v] : object)
				if (k == key)
					return v;
		return none;
	}
	const Value& at (size_t i) const
	{
		static const Value none;
		return type == Type::Array && i < array.size () ? array[i] : none;
	}
	double num (double fallback = 0) const { return type == Type::Number ? number : fallback; }
	std::string str (std::string fallback = {}) const { return type == Type::String ? string : fallback; }
};

/** Reads one JSON text; false (and `error` says why) when it is not one. */
bool parse (std::string_view text, Value& out, std::string* error = nullptr);

/** The text between quotes that reads back as `s`. */
std::string quote (std::string_view s);

} // namespace suonatore::json
