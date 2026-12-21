//! UI Automation control types in the engine's raw role vocabulary
//! (`crate::roles`), which `nodes.ts` maps onto ARIA names, so a WinForms
//! text box and an AppKit text field are both a `textbox`.

use windows::Win32::UI::Accessibility::*;

/// What a role is read from besides the control type.
#[derive(Default)]
pub struct Traits {
    /// The element offers the Selection pattern: a list whose items are picked.
    pub selects: bool,
    /// The element's heading level, from `HeadingLevel` (`HeadingLevel1` is 1).
    pub heading: Option<u32>,
}

/// The raw role of an element of `control_type`.
#[allow(non_upper_case_globals)]
pub fn role(control_type: UIA_CONTROLTYPE_ID, traits: &Traits) -> &'static str {
    match control_type {
        // WPF and UWP give a toggle button the Button type and the Toggle pattern.
        UIA_ButtonControlTypeId => "button",
        UIA_CalendarControlTypeId => "grid",
        UIA_CheckBoxControlTypeId => "checkbox",
        UIA_ComboBoxControlTypeId => "combobox",
        UIA_DataGridControlTypeId => "grid",
        UIA_DataItemControlTypeId => "row",
        UIA_DocumentControlTypeId => "document",
        UIA_EditControlTypeId => "textfield",
        UIA_GroupControlTypeId => "group",
        UIA_HeaderControlTypeId => "group",
        UIA_HeaderItemControlTypeId => "column",
        UIA_HyperlinkControlTypeId => "link",
        UIA_ImageControlTypeId => "image",
        UIA_ListControlTypeId if traits.selects => "listbox",
        UIA_ListControlTypeId => "list",
        // An item of a list that selects is an option, as in a browser's list box.
        UIA_ListItemControlTypeId => "option",
        UIA_MenuBarControlTypeId | UIA_MenuControlTypeId => "menu",
        UIA_MenuItemControlTypeId => "menuitem",
        UIA_PaneControlTypeId => "group",
        UIA_ProgressBarControlTypeId => "progressbar",
        UIA_RadioButtonControlTypeId => "radiobutton",
        UIA_ScrollBarControlTypeId => "scrollbar",
        UIA_SemanticZoomControlTypeId => "group",
        UIA_SeparatorControlTypeId => "separator",
        UIA_SliderControlTypeId => "slider",
        UIA_SpinnerControlTypeId => "incrementor",
        UIA_SplitButtonControlTypeId => "menubutton",
        UIA_StatusBarControlTypeId => "status",
        UIA_TabControlTypeId => "tablist",
        UIA_TabItemControlTypeId => "tab",
        UIA_TableControlTypeId => "table",
        UIA_TextControlTypeId if traits.heading.is_some() => "heading",
        UIA_TextControlTypeId => "statictext",
        UIA_ThumbControlTypeId => "handle",
        UIA_TitleBarControlTypeId => "titlebar",
        UIA_ToolBarControlTypeId | UIA_AppBarControlTypeId => "toolbar",
        UIA_ToolTipControlTypeId => "tooltip",
        UIA_TreeControlTypeId => "outline",
        UIA_TreeItemControlTypeId => "treeitem",
        UIA_WindowControlTypeId => "window",
        _ => "unknown",
    }
}

/// A heading's level from its `HeadingLevel` property: `HeadingLevel1` (80051) through `HeadingLevel9`, else none.
pub fn heading_level(value: i32) -> Option<u32> {
    let level = value - HeadingLevel_None.0;
    (1..=9).contains(&level).then_some(level as u32)
}

#[cfg(test)]
mod tests {
    use super::{Traits, heading_level, role};
    use windows::Win32::UI::Accessibility::*;

    #[test]
    fn reads_a_list_that_selects_as_a_list_box() {
        assert_eq!(role(UIA_ListControlTypeId, &Traits { selects: true, ..Traits::default() }), "listbox");
        assert_eq!(role(UIA_ListControlTypeId, &Traits::default()), "list");
        assert_eq!(role(UIA_ListItemControlTypeId, &Traits::default()), "option");
    }

    #[test]
    fn reads_a_text_with_a_heading_level_as_a_heading() {
        assert_eq!(heading_level(HeadingLevel1.0), Some(1));
        assert_eq!(heading_level(HeadingLevel_None.0), None);
        assert_eq!(role(UIA_TextControlTypeId, &Traits { heading: Some(2), ..Traits::default() }), "heading");
        assert_eq!(role(UIA_TextControlTypeId, &Traits::default()), "statictext");
    }

    #[test]
    fn reads_an_edit_as_a_text_field() {
        assert_eq!(role(UIA_EditControlTypeId, &Traits::default()), "textfield");
        assert_eq!(role(UIA_CustomControlTypeId, &Traits::default()), "unknown");
    }
}
