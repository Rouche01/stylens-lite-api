const OUTFIT_EXTRACTION_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	properties: {
		items: {
			type: 'array',
			items: {
				type: 'object',
				additionalProperties: false,
				properties: {
					category: {
						type: 'string',
						enum: ['outerwear', 'top', 'bottom', 'dress', 'shoes', 'accessories'],
					},
					subcategory: { type: 'string' },
					color: { type: 'string' },
					material: { type: ['string', 'null'] },
					style: {
						type: 'array',
						items: { type: 'string' },
					},
					confidence: {
						type: 'number',
						minimum: 0,
						maximum: 1,
					},
				},
				required: ['category', 'subcategory', 'color', 'material', 'style', 'confidence'],
			},
		},
	},
	required: ['items'],
};

const OUTFIT_EXTRACTION_SCHEMA_V2 = {
	type: "object",
	properties: {
		items: {
			type: "array",
			items: {
				type: "object",
				properties: {
					label: {
						type: "string",
						description:
							"Type-first garment name WITHOUT a leading color — e.g. baseball cap, leather jacket, jeans (not 'black baseball cap')",
					},
					category: {
						type: "string",
						enum: ["top", "bottom", "outerwear", "footwear", "accessory", "full-body"],
						description: "The category of the clothing item",
					},
					subcategory: {
						type: "string",
						enum: [
							"t-shirt", "shirt", "sweater", "hoodie", "sweatshirt", "tank-top", "polo", "crop-top",
							"jeans", "pants", "shorts", "skirt", "sweatpants", "leggings",
							"jacket", "coat", "blazer", "vest", "cardigan",
							"sneakers", "boots", "loafers", "heels", "flats", "sandals", "slippers",
							"dress", "jumpsuit", "suit",
							"bag", "jewelry", "hat", "eyewear", "belt", "scarf", "watch", "socks", "gloves",
							"other"
						],
						description: "The granular subcategory of the clothing item matching its category",
					},
					color: {
						type: "string",
						description:
							"Primary color ONLY here — single word or hyphen shade (black, navy, olive, light-blue). Do not put color in label. Caps: faded olive ≠ black; light denim ≠ gray.",
					},
					pattern: {
						type: "string",
						enum: ["solid", "striped", "checked", "graphic", "camo", "floral", "other"],
						description: "The pattern of the clothing item",
					},
					style_tags: {
						type: "array",
						items: { type: "string" },
						minItems: 1,
						description: "2-3 style tags e.g. streetwear, casual, formal",
					},
					confidence: {
						type: "string",
						enum: ["high", "medium", "low"],
						description: "high if clearly visible, medium if partially visible, low if heavily obscured",
					},
					bounding_box: {
						type: "object",
						properties: {
							x: {
								type: "number",
								description: "Left edge as % of the oriented image width (0-100, one decimal). Tight to the garment, not a 10% guess.",
							},
							y: {
								type: "number",
								description: "Top edge as % of the oriented image height (0-100, one decimal).",
							},
							width: {
								type: "number",
								description: "Garment width as % of oriented image width (0-100, one decimal). Not the right edge.",
							},
							height: {
								type: "number",
								description: "Garment height as % of oriented image height (0-100, one decimal). Not the bottom edge.",
							},
						},
						required: ["x", "y", "width", "height"],
						additionalProperties: false,
					},
				},
				required: [
					"label",
					"category",
					"subcategory",
					"color",
					"pattern",
					"style_tags",
					"confidence",
					"bounding_box",
				],
				additionalProperties: false,
			},
		},
	},
	required: ["items"],
	additionalProperties: false,
};

export const OUTFIT_EXTRACTION_RESPONSE_FORMAT = {
	type: 'json_schema' as const,
	name: 'OutfitExtractionResponse',
	schema: OUTFIT_EXTRACTION_SCHEMA_V2
};
