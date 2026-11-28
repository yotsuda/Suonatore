#include "json.h"

#include <charconv>
#include <cstdio>

namespace suonatore::json {

namespace {

struct Reader
{
	std::string_view s;
	size_t i = 0;
	std::string error;
	int depth = 0;

	bool fail (const char* what)
	{
		if (error.empty ())
			error = std::string (what) + " at " + std::to_string (i);
		return false;
	}
	void space ()
	{
		while (i < s.size () && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r'))
			++i;
	}
	bool literal (std::string_view word)
	{
		if (s.substr (i, word.size ()) != word)
			return fail ("an unknown word");
		i += word.size ();
		return true;
	}
	static void utf8 (std::string& out, uint32_t c)
	{
		if (c < 0x80)
			out += static_cast<char> (c);
		else if (c < 0x800)
		{
			out += static_cast<char> (0xC0 | (c >> 6));
			out += static_cast<char> (0x80 | (c & 0x3F));
		}
		else if (c < 0x10000)
		{
			out += static_cast<char> (0xE0 | (c >> 12));
			out += static_cast<char> (0x80 | ((c >> 6) & 0x3F));
			out += static_cast<char> (0x80 | (c & 0x3F));
		}
		else
		{
			out += static_cast<char> (0xF0 | (c >> 18));
			out += static_cast<char> (0x80 | ((c >> 12) & 0x3F));
			out += static_cast<char> (0x80 | ((c >> 6) & 0x3F));
			out += static_cast<char> (0x80 | (c & 0x3F));
		}
	}
	bool hex4 (uint32_t& c)
	{
		if (i + 4 > s.size ())
			return fail ("a short \\u");
		c = 0;
		for (int k = 0; k < 4; ++k)
		{
			char h = s[i++];
			c <<= 4;
			if (h >= '0' && h <= '9') c |= h - '0';
			else if (h >= 'a' && h <= 'f') c |= h - 'a' + 10;
			else if (h >= 'A' && h <= 'F') c |= h - 'A' + 10;
			else return fail ("a bad \\u");
		}
		return true;
	}
	bool string (std::string& out)
	{
		++i; // the opening quote
		while (i < s.size ())
		{
			char c = s[i++];
			if (c == '"')
				return true;
			if (c != '\\')
			{
				out += c;
				continue;
			}
			if (i >= s.size ())
				break;
			char e = s[i++];
			switch (e)
			{
				case '"': out += '"'; break;
				case '\\': out += '\\'; break;
				case '/': out += '/'; break;
				case 'b': out += '\b'; break;
				case 'f': out += '\f'; break;
				case 'n': out += '\n'; break;
				case 'r': out += '\r'; break;
				case 't': out += '\t'; break;
				case 'u':
				{
					uint32_t c1;
					if (!hex4 (c1))
						return false;
					if (c1 >= 0xD800 && c1 < 0xDC00 && s.substr (i, 2) == "\\u")
					{
						i += 2;
						uint32_t c2;
						if (!hex4 (c2))
							return false;
						c1 = 0x10000 + ((c1 - 0xD800) << 10) + (c2 - 0xDC00);
					}
					utf8 (out, c1);
					break;
				}
				default: return fail ("a bad escape");
			}
		}
		return fail ("an unended string");
	}
	bool value (Value& v)
	{
		if (++depth > 64)
			return fail ("too deep");
		space ();
		if (i >= s.size ())
			return fail ("the end");
		char c = s[i];
		bool ok = true;
		if (c == '{')
		{
			v.type = Value::Type::Object;
			++i;
			space ();
			if (i < s.size () && s[i] == '}')
				++i;
			else
				for (;;)
				{
					space ();
					if (i >= s.size () || s[i] != '"')
					{
						ok = fail ("a key");
						break;
					}
					std::string key;
					if (!string (key))
					{
						ok = false;
						break;
					}
					space ();
					if (i >= s.size () || s[i] != ':')
					{
						ok = fail ("a colon");
						break;
					}
					++i;
					Value member;
					if (!value (member))
					{
						ok = false;
						break;
					}
					v.object.emplace_back (std::move (key), std::move (member));
					space ();
					if (i < s.size () && s[i] == ',')
					{
						++i;
						continue;
					}
					if (i < s.size () && s[i] == '}')
					{
						++i;
						break;
					}
					ok = fail ("a comma or }");
					break;
				}
		}
		else if (c == '[')
		{
			v.type = Value::Type::Array;
			++i;
			space ();
			if (i < s.size () && s[i] == ']')
				++i;
			else
				for (;;)
				{
					Value item;
					if (!value (item))
					{
						ok = false;
						break;
					}
					v.array.push_back (std::move (item));
					space ();
					if (i < s.size () && s[i] == ',')
					{
						++i;
						continue;
					}
					if (i < s.size () && s[i] == ']')
					{
						++i;
						break;
					}
					ok = fail ("a comma or ]");
					break;
				}
		}
		else if (c == '"')
		{
			v.type = Value::Type::String;
			ok = string (v.string);
		}
		else if (c == 't')
		{
			v.type = Value::Type::Bool;
			v.boolean = true;
			ok = literal ("true");
		}
		else if (c == 'f')
		{
			v.type = Value::Type::Bool;
			ok = literal ("false");
		}
		else if (c == 'n')
			ok = literal ("null");
		else
		{
			v.type = Value::Type::Number;
			size_t start = i;
			while (i < s.size () && (s[i] == '-' || s[i] == '+' || s[i] == '.' || s[i] == 'e' || s[i] == 'E' || (s[i] >= '0' && s[i] <= '9')))
				++i;
			auto [end, ec] = std::from_chars (s.data () + start, s.data () + i, v.number);
			if (ec != std::errc () || end != s.data () + i || i == start)
				ok = fail ("a number");
		}
		--depth;
		return ok;
	}
};

} // namespace

bool parse (std::string_view text, Value& out, std::string* error)
{
	Reader r {text};
	out = Value {};
	bool ok = r.value (out);
	if (ok)
	{
		r.space ();
		if (r.i != text.size ())
			ok = r.fail ("text after the value");
	}
	if (!ok && error)
		*error = r.error;
	return ok;
}

std::string quote (std::string_view s)
{
	std::string out = "\"";
	for (unsigned char c : s)
	{
		switch (c)
		{
			case '"': out += "\\\""; break;
			case '\\': out += "\\\\"; break;
			case '\n': out += "\\n"; break;
			case '\r': out += "\\r"; break;
			case '\t': out += "\\t"; break;
			default:
				if (c < 0x20)
				{
					char buf[8];
					std::snprintf (buf, sizeof buf, "\\u%04x", c);
					out += buf;
				}
				else
					out += static_cast<char> (c);
		}
	}
	return out + "\"";
}

} // namespace suonatore::json
